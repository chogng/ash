import { languagePackCatalog as chineseCatalog } from '../../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import type { ITextResourceStore } from '../../../../../services/textmodelResolver/common/textResourceStore.js';
import { TestUriIdentityServices } from '../../../../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { GitHubSettingsModel } from '../../../browser/githubSettingsModel.js';
import { AccountPolicyService, IAccountPolicyService } from '../../../../../services/policies/common/accountPolicyService.js';
import { IManagedSettingsUpdateService } from '../../../../../services/policies/common/managedSettingsUpdate.js';
import { ManagedSettingsUpdateService } from '../../../../../services/policies/browser/managedSettingsUpdateService.js';
import { ILogService, NullLoggerService } from '../../../../../../platform/log/common/log.js';
import { ManagementFormRenderer } from '../../../../preferences/browser/settingsTree.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { IAppServerRemoteAgentService } from '../../../../../services/remote/common/appServerRemoteAgentService.js';
import type { EditorPane } from '../../../../../browser/parts/editor/editorPane.js';
import '../../../../../../platform/theme/common/sizes/baseSizes.js';
import '../../../../../../editor/browser/widget/diffEditor/registrations.contribution.js';
import '../../../../comments/browser/comments.contribution.js';
import { COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING, type CommentThreadStyle } from '../../../../comments/common/commentsConfiguration.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import '../../../browser/github.contribution.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { setIconResolver } from '../../../../../../base/browser/ui/lxicons/lxicon.js';
import { getIconDefinition } from '../../../../../../platform/theme/common/iconRegistry.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { setNlsMessages } from '../../../../../../nls.js';
import { registerCodeEditorServices } from '../../../../../../editor/test/browser/testCodeEditor.js';
import { IWebWorkerService } from '../../../../../../platform/webWorker/browser/webWorkerService.js';
import { WebWorkerService } from '../../../../../../platform/webWorker/browser/webWorkerServiceImpl.js';
import { IAccountService, type AccountState } from '../../../../../../platform/accounts/common/accountService.js';
import { AppServerProtocolClient } from '../../../../../../platform/agentHost/browser/appServerProtocolClient.js';
import { WEB_APP_SERVER_CONNECT_EVENT, WEB_APP_SERVER_CONNECTED_EVENT, WEB_APP_SERVER_FRAME_EVENT, WEB_APP_SERVER_PROTOCOL_VERSION, type AppServerTransport } from '../../../../../../platform/agentHost/common/appServerTransport.js';
import { createTestInitializeResult } from '../../../../../../platform/agentHost/test/common/testAppServerProtocol.js';
import { AppServerGitHubService } from '../../../../../../platform/github/browser/appServerGitHubService.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../../../services/storage/browser/storageService.js';
import { URI } from '../../../../../../base/common/uri.js';
import { IWorkingCopyService } from '../../../../../services/workingCopy/common/workingCopyService.js';
import { IWorkingCopyFileService, WorkingCopyFileService } from '../../../../../services/workingCopy/common/workingCopyFileService.js';
import { IGitHubService } from '../../../../../../platform/github/common/githubService.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { AccessibleViewRegistry } from '../../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IAccessibleViewService, type AccessibleViewType } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { IEditorPart } from '../../../../../browser/parts/editor/editorPart.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IDialogsModel, IWorkbenchDialogHandler } from '../../../../../common/dialogs.js';
import { DialogService } from '../../../../../services/dialogs/common/dialogService.js';
import { BrowserDialogHandler } from '../../../../../browser/parts/dialogs/dialogHandler.js';
import { DialogHandlerContribution } from '../../../../../browser/parts/dialogs/dialog.web.contribution.js';
import { bindTestColorTheme } from '../../../../../../../../test/fixtures/browser/themeFixture.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { darkColorTheme, highContrastDarkColorTheme, lightColorTheme } from '../../../../../../platform/theme/common/colorTheme.js';
import { EditorPanes } from '../../../../../browser/editor.js';

import { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { IGitHubConnectionService } from '../../../../../services/accounts/common/gitHubConnectionService.js';
import { CommandService } from '../../../../../services/commands/common/commandService.js';
import { BrowserTextModelService } from '../../../../../services/textmodelResolver/browser/browserTextModelService.js';
import { ITextModelResourceService } from '../../../../../services/textmodelResolver/common/textModelResourceService.js';

if (new URL(location.href).searchParams.has('zh')) { setNlsMessages('zh-CN', chineseCatalog.bundles); }
interface Request { id: number; method: string; params: Record<string, unknown>; }
const head = 'a'.repeat(40); const base = 'b'.repeat(40);
const file = { filename: 'new.rs', previousFilename: 'old.rs', status: 'renamed', additions: 1, deletions: 1, changes: 2, patch: '@@ -1 +1 @@\n-old\n+new' };
const secondFile = { ...file, filename: 'second.rs', previousFilename: null, status: 'modified' };
const comment = { id: 'comment-1', author: 'Alice', body: 'Please explain', url: 'https://github.com/team/repo/pull/7#discussion', canUpdate: true, canDelete: true };
class ReviewTransport implements AppServerTransport {
	public managedFailure: string | undefined;
	private managedSuccessAt: number | null = null;
	private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
	public readonly requests: Request[] = [];
	public accountCatalog = [{ id: 'alice', host: 'github.com', login: 'Alice', status: 'ready', credentialRevision: '1',
		...(location.search.includes('identityOnly') ? { oauthScopes: [] as string[] } : {}),
	}, { id: 'ghe.example/42', host: 'ghe.example', login: 'EnterpriseAlice', status: 'ready', credentialRevision: '1' }];
	public notificationRead = false;
	public notificationReadAll = false;
	public commentBody = comment.body;
	public users: string[] = ['reviewer'];
	public teams: string[] = [];
	public commit = head;
	public resolved = false;
	public merged = false;
	public failure: string | undefined;
	public heldMethod: string | undefined;
	private held: Request | undefined;
	public on(event: string, listener: (payload: unknown) => void): void { let listeners = this.listeners.get(event); if (!listeners) { listeners = new Set(); this.listeners.set(event, listeners); } listeners.add(listener); }
	public off(event: string, listener: (payload: unknown) => void): void { this.listeners.get(event)?.delete(listener); }
	private emit(event: string, payload: unknown): void { for (const listener of this.listeners.get(event) ?? []) { listener(payload); } }
	public send(event: string, payload?: unknown): void {
		if (event === WEB_APP_SERVER_CONNECT_EVENT) { this.emit(WEB_APP_SERVER_CONNECTED_EVENT, { protocolVersion: WEB_APP_SERVER_PROTOCOL_VERSION, workspaceId: 'review-test', workspaceRoot: '/workspace' }); return; }
		if (event !== WEB_APP_SERVER_FRAME_EVENT) { return; }
		const request = JSON.parse((payload as { frame: string; }).frame) as Request; this.requests.push(request);
		if (request.method === this.heldMethod) { this.held = request; return; }
		this.dispatch(request);
	}
	private pr(number = 7) { return { number, title: number === 7 ? '<img src=x onerror=alert(1)> Review change' : 'Another pull request', body: 'PR description', url: `https://github.com/team/repo/pull/${number}`, state: this.merged ? 'closed' : 'open', draft: false, mergedAt: this.merged ? 'now' : null, headCommit: this.commit, headBranch: 'feature', headRepository: 'contributor/fork', baseBranch: 'main', mergeable: null, autoMerge: false }; }
	private issue() { return { number: 9, title: 'Fix issue', url: 'https://github.com/team/repo/issues/9', state: 'open', labels: ['bug'], assignees: ['Alice'], updatedAt: 'now' }; }
	private dispatch(request: Request): void {
		if (this.failure && (request.method === 'github/pullRequest/review' || request.method === 'github/comment/create')) { this.respond(request, undefined, this.failure); return; }
		switch (request.method) {
			case 'github/account/managedSettings': {
				if (!this.managedFailure) { this.managedSuccessAt = 200; }
				this.respond(request, {
					settings: this.managedSuccessAt === null ? null : { model: 'audit/model' },
					refresh: this.managedFailure
						? { state: 'failed', lastAttemptAt: 300, lastSuccessAt: this.managedSuccessAt,
							failure: this.managedFailure === 'GitHubManagedSettingsUpdateRequired' ? 'updateRequired' : 'unavailable' }
						: { state: 'ready', lastAttemptAt: 100, lastSuccessAt: this.managedSuccessAt },
				});
				break;
			}
			case 'initialize': this.respond(request, createTestInitializeResult()); break;
			case 'github/account/list': this.respond(request, { accounts: this.accountCatalog }); break;
			case 'github/notifications/list': this.respond(request, { notifications: this.notificationReadAll ? [] : [{ id: String(request.params.page), title: request.params.page === 1 ? 'Review requested' : 'Issue mentioned', subjectType: 'PullRequest', unread: !this.notificationRead, reason: 'review_requested', updatedAt: 'now', repository: { host: request.params.accountId === 'alice' ? 'github.com' : 'ghe.example', owner: 'team', name: 'repo' }, url: 'https://github.com/team/repo/pull/7' }], nextPage: request.params.page === 1 ? 2 : null }); break;
			case 'github/notifications/read': this.notificationRead = true; this.respond(request, null); break;
			case 'github/notifications/readAll': this.notificationReadAll = true; this.respond(request, null); break;
			case 'github/repository/fork': this.respond(request, { fullName: `${request.params.organization ?? 'Alice'}/${request.params.name}`, url: `https://github.com/${request.params.organization ?? 'Alice'}/${request.params.name}`, defaultBranch: 'main' }); break;
			case 'github/account/connect': { const account = { id: `${request.params.host}/99`, host: request.params.host as string, login: 'TokenUser', status: 'ready', credentialRevision: '1' }; this.accountCatalog = [...this.accountCatalog, account]; this.respond(request, account); break; }
			case 'github/pullRequest/reviewers': this.respond(request, { users: this.users, teams: this.teams }); break;
			case 'github/pullRequest/reviewers/change': this.users = request.params.change === 'request' ? [...this.users, ...request.params.users as string[]] : this.users.filter(user => !(request.params.users as string[]).includes(user)); this.teams = request.params.change === 'request' ? [...this.teams, ...request.params.teams as string[]] : this.teams.filter(team => !(request.params.teams as string[]).includes(team)); this.respond(request, { users: this.users, teams: this.teams }); break;
			case 'github/pullRequest/comment/update': this.commentBody = request.params.body as string; this.respond(request, { ...comment, body: this.commentBody }); break;
			case 'github/pullRequest/comment/delete': this.respond(request, null); break;
			case 'github/repository/read': this.respond(request, { fullName: 'team/repo', defaultBranch: 'main', allowMergeCommit: true, allowSquashMerge: true, allowRebaseMerge: false, allowAutoMerge: true }); break;
			case 'github/pullRequest/list': this.respond(request, { pullRequests: [this.pr(request.params.page === 1 ? 7 : 8)], nextPage: request.params.page === 1 ? 2 : null }); break;
			case 'github/pullRequest/read': this.respond(request, this.pr(Number(request.params.number))); break;
			case 'github/pullRequest/create': this.respond(request, { ...this.pr(10), title: request.params.title, body: request.params.body }); break;
			case 'github/pullRequest/update': this.respond(request, { ...this.pr(), title: request.params.title ?? this.pr().title, body: request.params.body ?? this.pr().body, state: request.params.state ?? 'open' }); break;
			case 'github/pullRequest/diff': this.respond(request, { baseCommit: base, files: { files: request.params.page === 1 ? [file] : [secondFile, { ...file, filename: 'binary.bin', previousFilename: null, status: 'added', patch: null }], nextPage: request.params.page === 1 ? 2 : null, limitReached: false } }); break;
			case 'github/file/read': this.respond(request, request.params.path === 'binary.bin' ? { kind: 'binary' } : { kind: 'text', text: request.params.commit === base ? 'old\n' : 'new\n' }); break;
			case 'github/checks': this.respond(request, { state: 'success', statuses: [], checks: [{ id: Number(request.params.page), name: request.params.page === 1 ? 'unit tests' : 'integration tests', status: 'completed', conclusion: 'success', detailsUrl: null }], nextPage: request.params.page === 1 ? 2 : null }); break;
			case 'github/pullRequest/reviews': this.respond(request, { reviews: [], nextPage: null }); break;
			case 'github/pullRequest/review': this.respond(request, { id: 1, body: request.params.body, state: 'COMMENTED', url: 'https://github.com/team/repo/pull/7#review', commit: request.params.commit, submittedAt: 'now' }); break;
			case 'github/pullRequest/threads': {
				const thread = { id: 'thread-1', path: 'new.rs', line: 1, side: 'RIGHT', resolved: this.resolved, outdated: false, canResolve: true, comments: { comments: [{ ...comment, body: this.commentBody }], nextCursor: 'comment-cursor' } };
				const threads = request.params.cursor
					? [
						{ ...thread, id: 'thread-2', path: secondFile.filename, comments: { comments: [{ ...comment, id: 'second-comment', body: 'Discussion on second file' }], nextCursor: null } },
						{ ...thread, id: 'thread-3', path: secondFile.filename, outdated: true, comments: { comments: [{ ...comment, id: 'outdated-comment', body: 'Discussion on an earlier revision' }], nextCursor: null } },
					]
					: [thread];
				this.respond(request, { threads, nextCursor: request.params.cursor ? null : 'thread-cursor' });
				break;
			}
			case 'github/pullRequest/thread/read': this.respond(request, { comments: [{ ...comment, id: 'comment-2', body: 'More discussion' }], nextCursor: null }); break;
			case 'github/pullRequest/thread/reply': this.respond(request, { ...comment, id: 'reply', body: request.params.body }); break;
			case 'github/pullRequest/thread/resolve': this.resolved = request.params.state === 'resolved'; this.respond(request, null); break;
			case 'github/pullRequest/merge': this.merged = true; this.respond(request, { merged: true, commit: 'd'.repeat(40), message: 'Merged' }); break;
			case 'github/pullRequest/autoMerge': this.respond(request, null); break;
			case 'github/issue/list': this.respond(request, { issues: [this.issue()], nextPage: null, notice: '' }); break;
			case 'github/issue/read': this.respond(request, { issue: this.issue(), body: 'Issue description', comments: [] }); break;
			case 'github/comment/list': this.respond(request, Number(request.params.number) === 7 ? { comments: [{ id: request.params.page === 1 ? 1 : 2, body: request.params.page === 1 ? 'Codex Review Summary' : 'Follow-up review result', url: 'https://github.com/team/repo/pull/7#comment', updatedAt: 'now' }], nextPage: request.params.page === 1 ? 2 : null } : { comments: [], nextPage: null }); break;
			case 'github/comment/create': this.respond(request, { id: 12, body: request.params.body, url: 'https://github.com/team/repo/issues/9#comment', updatedAt: 'now' }); break;
			case 'github/issue/create': case 'github/issue/update': this.respond(request, { issue: { ...this.issue(), title: request.params.title ?? 'Fix issue', state: request.params.state ?? 'open', labels: request.params.labels ?? ['bug'], assignees: request.params.assignees ?? ['Alice'] }, body: request.params.body ?? 'Issue description' }); break;
			case 'github/cancel': this.respond(request, { status: 'requested' }); break;
			default: throw new Error(`Unexpected method: ${request.method}`);
		}
	}
	private respond(request: Request, result: unknown, error?: string): void { this.emit(WEB_APP_SERVER_FRAME_EVENT, { frame: JSON.stringify({ jsonrpc: '2.0', id: request.id, ...(error ? { error: { code: -32070, message: error, data: { kind: error } } } : { result }) }) }); }
	public release(): void { const request = this.held!; this.held = undefined; this.heldMethod = undefined; this.dispatch(request); }
}

const resources = new DisposableStore();
const uriIdentityServices = resources.add(new TestUriIdentityServices());
const services = resources.add(new InstantiationService());
services.registerInstance(IStorageService, resources.add(new BrowserStorageService({ ownerWindow: window, workspaceId: 'github-review', backend: window.localStorage, flushInterval: 0 })));
setIconResolver(document, icon => getIconDefinition(icon));
const theme = resources.add(new TestThemeService(darkColorTheme)); services.registerInstance(IThemeService, theme);
resources.add(bindTestColorTheme(theme, document.body));
const transport = new ReviewTransport(); const client = new AppServerProtocolClient(transport); resources.add(toDisposable(() => client.dispose())); await client.connect();
transport.managedFailure = new URL(location.href).searchParams.get('managedFailure') ?? undefined;
services.registerInstance(IGitHubService, new AppServerGitHubService(client));
const localRepository = { id: 'local-repo', label: 'Local repo', path: '/workspace', root: URI.file('/workspace') };
const gitRequests: { method: string; params: Record<string, unknown>; }[] = [];
let dirty = false;
resources.add(CommandsRegistry.register('git.getRepositoryContexts', () => [{ ...localRepository, root: localRepository.root.toString(), head: { type: 'branch', name: 'pr/7', objectId: 'd'.repeat(40) }, remotes: [{ name: 'origin', identity: { provider: 'github', host: 'github.com', owner: 'team', repository: 'repo' } }, { name: 'fork', identity: { provider: 'github', host: 'github.com', owner: 'contributor', repository: 'fork' } }] }]));
resources.add(CommandsRegistry.register('git.executeRepositoryCommand', (_accessor, repositoryId, command) => { gitRequests.push({ method: 'git/command', params: { command, repositoryId } }); return { outcome: 'completed' }; }));

const workingCopies = {
	get dirtyWorkingCopies() { return dirty ? [{ resource: URI.file('/workspace/a.rs'), isDirty: true }] : []; },
} as unknown as IWorkingCopyService;
services.registerInstance(IWorkingCopyService, workingCopies);
uriIdentityServices.registerInstance(IWorkingCopyService, workingCopies);
services.registerInstance(IWorkingCopyFileService, uriIdentityServices.createInstance(WorkingCopyFileService));
const accounts = resources.add(new Emitter<AccountState>());
const loggedOut: { provider: string; accountId?: string; }[] = [];
const browserHosts: (string | undefined)[] = [];
const accessRequests: string[] = [];
const initialAccount: AccountState = { revision: 1n, accounts: [{ provider: 'github', accountId: 'alice', credentialRevision: 1n, status: 'ready' }, { provider: 'chatgpt-subscription', accountId: 'codex', displayName: 'Existing Codex account', credentialRevision: 1n, status: 'ready' }] };
services.registerInstance(IAppServerRemoteAgentService, { _serviceBrand: undefined, connectionState: 'connected', connection: { kind: 'local', generation: 1 }, onDidChangeConnection: Event.None, onDidChangeConnectionState: Event.None, reconnect: async () => ({ kind: 'alreadyConnected' }), rollbackRuntime: async () => ({ kind: 'cancelled' }) });
services.registerInstance(IAccountService, { _serviceBrand: undefined, readRateLimits: async () => { throw new Error('Unexpected subscription limit query'); }, onDidChangeAccounts: accounts.event, onDidCompleteLogin: Event.None, read: async () => initialAccount, startLogin: async () => { throw new Error('Not used'); }, cancelLogin: async () => { }, logout: async (provider, accountId) => { loggedOut.push({ provider, accountId }); transport.accountCatalog = transport.accountCatalog.filter(account => account.id !== accountId); accounts.fire({ revision: 2n, accounts: transport.accountCatalog.map(account => ({ provider: 'github', accountId: account.id, credentialRevision: BigInt(account.credentialRevision), status: 'ready' })) }); } });
services.registerInstance(IGitHubConnectionService, { _serviceBrand: undefined, isConnecting: false, connect: async target => {
	if (typeof target !== 'object') { browserHosts.push(target); return; }
	const account = transport.accountCatalog.find(account => account.id === target.accountId);
	if (!account?.oauthScopes) throw new Error('Unexpected permission request');
	accessRequests.push(target.access);
	account.oauthScopes.push(target.access === 'repository' ? 'repo' : 'notifications');
	account.credentialRevision = String(Number(account.credentialRevision) + 1);
	const revision = BigInt(account.credentialRevision);
	accounts.fire({ revision, accounts: [{ provider: 'github', accountId: account.id, credentialRevision: revision, status: 'ready' }] });
}, cancel: async () => { } });
services.registerInstance(ILogService, new NullLoggerService());
const accountPolicies = resources.add(services.createInstance(AccountPolicyService));
services.registerInstance(IAccountPolicyService, accountPolicies);
services.registerSingleton(IManagedSettingsUpdateService, () => services.createInstance(ManagedSettingsUpdateService));
await accountPolicies.updatePolicyDefinitions({ ChatDefaultModel: { type: 'string', managedSettings: { model: { type: 'string' } } } });
services.registerInstance(IAccessibleViewService, { _serviceBrand: undefined, show: () => true, getOpenAriaHint: () => undefined, disableHint: async () => { }, showAccessibleViewHelp: () => { }, dispose() { }, [Symbol.dispose]() { } });
services.registerInstance(ITextModelResourceService, resources.add(uriIdentityServices.createInstance(BrowserTextModelService, { onDidChange: Event.None, resolve: async request => ({ resource: request.resource, text: request.bootstrapText!, revision: undefined }), save: async () => { throw new Error('Review snapshots are read-only'); } } satisfies ITextResourceStore, {})));
const dialogs = resources.add(new DialogService()); services.registerInstance(IDialogService, dialogs); services.registerInstance(IDialogsModel, dialogs.model); services.registerInstance(IWorkbenchDialogHandler, new BrowserDialogHandler(document.body));
resources.add(new DialogHandlerContribution(dialogs.model, services.get(IWorkbenchDialogHandler)));
const external: string[] = [];
// Keep browser navigation observable without sending writes to a real repository.
services.registerInstance(IOpenerService, { open: async (uri: URI | string) => { external.push(uri.toString()); return true; } } as IOpenerService);
registerCodeEditorServices(services);
services.registerInstance(IWebWorkerService, new WebWorkerService());
let pane: EditorPane | undefined;
services.registerInstance(IEditorPart, { get activePane() { return pane; } } as IEditorPart);
services.registerInstance(IEditorService, {
	_serviceBrand: undefined,
	save: async () => { throw new Error('Saving is outside this fixture'); },
	saveAll: async () => { throw new Error('Saving is outside this fixture'); },
	onDidActiveEditorChange: Event.None, onDidVisibleEditorsChange: Event.None, activeEditor: undefined, visibleEditors: [], activeEditorPane: undefined, visibleEditorPanes: [], openEditor: async input => {
		if (pane) { pane.dispose(); }
		const createdPane = await EditorPanes.getEditorPane(input)!.create({ instantiationService: services });
		pane = createdPane;
		createdPane.create(document.getElementById('github')!);
		createdPane.layout({ width: innerWidth, height: innerHeight });
		await createdPane.setInput(input, new AbortController().signal);
		createdPane.focus();
	}, focusActiveEditor: () => pane!.focus()
});
function showSettings(): void {
	pane?.dispose(); pane = undefined;
	const root = document.getElementById('github')!; root.replaceChildren();
	const model = resources.add(services.createInstance(GitHubSettingsModel, async () => { root.replaceChildren(); }));
	const section = resources.add(services.createInstance(ManagementFormRenderer, root, model, AccessibleViewProviderId.GitHubSettings, AccessibilityVerbositySettingId.GitHubSettings));
	const item = Array.from(section.getNodes()[0]!.children!)[0]!.element;
	if (item.kind === 'item' && 'rendererId' in item.value) { root.append(section.renderItem(item.value)); }
	section.setVisible(true);
}
resources.add(CommandsRegistry.register('workbench.action.openManagement', (_accessor, section) => {
	if (section !== 'github') throw new Error(`Unexpected management section: ${section}`);
	showSettings();
}));
const commands = resources.add(new CommandService(services));
window.ashGitHubReview = {
	setCommentStyle: style => services.get(IConfigurationService).updateValue(COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING, style),
	managedFailure: kind => { transport.managedFailure = kind; },
	external, settings: showSettings, requests: transport.requests, gitRequests, loggedOut, browserHosts, accessRequests, dirty: () => { dirty = true; }, open: () => commands.executeCommand('workbench.action.github.open'), close: () => { pane?.dispose(); pane = undefined; },
	changeHead: () => { transport.commit = 'c'.repeat(40); }, fail: () => { transport.failure = 'GitHubSubmissionUncertain'; },
	hold: method => { transport.heldMethod = method; }, release: () => transport.release(),
	replaceAccount: () => accounts.fire({ revision: 2n, accounts: [{ provider: 'github', accountId: 'bob', credentialRevision: 2n, status: 'ready' }] }),
	theme: name => theme.setColorTheme(name === 'light' ? lightColorTheme : highContrastDarkColorTheme),
	accessibleContent: type => {
		const implementations = AccessibleViewRegistry.getImplementations();
		const focusedSettings = implementations.find(item => item.type === type && item.name.startsWith('settingsSection-') && item.getProvider(services));
		return (focusedSettings ?? implementations.find(item => item.name === `githubEditor.${type}`))!.getProvider(services)!.provideContent();
	},
};
window.addEventListener('pagehide', () => { pane?.dispose(); resources.dispose(); }, { once: true });
if (new URL(location.href).searchParams.has('settings')) { showSettings(); } else { await window.ashGitHubReview.open(); }
declare global { interface Window { ashGitHubReview: { setCommentStyle(style: CommentThreadStyle): Promise<void>; managedFailure(kind: string | undefined): void; external: string[]; settings(): void; requests: Request[]; browserHosts: (string | undefined)[]; accessRequests: string[]; gitRequests: { method: string; params: Record<string, unknown>; }[]; loggedOut: { provider: string; accountId?: string; }[]; dirty(): void; open(): Promise<unknown>; close(): void; changeHead(): void; fail(): void; hold(method: string): void; release(): void; replaceAccount(): void; theme(name: 'light' | 'highContrast'): void; accessibleContent(type: AccessibleViewType): string; }; } }
