import '../../../../chat/browser/chat.shared.contribution.js';
import { ISessionSummaryHoverService, SessionSummaryHoverService } from '../../../../chat/browser/agentSessions/sessionSummaryHoverService.js';
import '../../../../../../platform/theme/common/sizes/baseSizes.js';
import { setNlsMessages } from '../../../../../../nls.js';
import { productLanguagePackCatalogs } from '../../../../../services/localization/common/localizationCatalogs.js';
import { Event, Emitter } from '../../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { registerCodeEditorServices } from '../../../../../../editor/test/browser/testCodeEditor.js';
import { IAccountService, type AccountState } from '../../../../../../platform/accounts/common/accountService.js';
import { AppServerProtocolClient } from '../../../../../../platform/agentHost/browser/appServerProtocolClient.js';
import { WEB_APP_SERVER_CONNECT_EVENT, WEB_APP_SERVER_CONNECTED_EVENT, WEB_APP_SERVER_FRAME_EVENT, WEB_APP_SERVER_PROTOCOL_VERSION, type AppServerTransport } from '../../../../../../platform/agentHost/common/appServerTransport.js';
import { createTestInitializeResult } from '../../../../../../platform/agentHost/test/common/testAppServerProtocol.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { BrowserLayoutService, ILayoutService } from '../../../../../../platform/layout/browser/layoutService.js';
import { AppServerGitHubService } from '../../../../../../platform/github/browser/appServerGitHubService.js';
import { IGitHubService } from '../../../../../../platform/github/common/githubService.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { ILoggerService, NullLoggerService } from '../../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../../../platform/theme/common/themeService.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../../../services/storage/browser/storageService.js';
import { bindTestColorTheme } from '../../../../../../../../test/fixtures/browser/themeFixture.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import { darkColorTheme, lightColorTheme, highContrastDarkColorTheme } from '../../../../../../platform/theme/common/colorTheme.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../../../common/contributions.js';
import { GitHubLinkPresentationContribution } from '../../../browser/githubLinkPresentation.contribution.js';
import { ChatListWidget } from '../../../../chat/browser/widget/chatListWidget.js';
import { renderMarkdown } from '../../../../../../base/browser/markdownRenderer.js';
import { ChatMarkdownDecorationsRenderer } from '../../../../chat/browser/widget/chatContentParts/chatMarkdownDecorationsRenderer.js';
import { IGitHubConnectionService } from '../../../../../services/accounts/common/gitHubConnectionService.js';
import '../../../../../services/dataChannel/browser/dataChannelService.js';

interface Request { readonly id: number; readonly method: string; readonly params: Record<string, unknown>; }
const sha = 'abcdef0123456789abcdef0123456789abcdef01';
class GitHubTransport implements AppServerTransport {
	private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
	public readonly requests: Request[] = [];
	private heldChecks: Request | undefined;
	private heldIssue: Request | undefined;
	public on(event: string, listener: (payload: unknown) => void): void {
		let listeners = this.listeners.get(event);
		if (!listeners) { listeners = new Set(); this.listeners.set(event, listeners); }
		listeners.add(listener);
	}
	public off(event: string, listener: (payload: unknown) => void): void { this.listeners.get(event)?.delete(listener); }
	private emit(event: string, payload: unknown): void { for (const listener of this.listeners.get(event) ?? []) { listener(payload); } }
	public send(event: string, payload?: unknown): void {
		if (event === WEB_APP_SERVER_CONNECT_EVENT) {
			this.emit(WEB_APP_SERVER_CONNECTED_EVENT, { protocolVersion: WEB_APP_SERVER_PROTOCOL_VERSION, workspaceId: 'github-test', workspaceRoot: '/workspace' });
			return;
		}
		if (event !== WEB_APP_SERVER_FRAME_EVENT) { return; }
		const request = JSON.parse((payload as { frame: string; }).frame) as Request;
		this.requests.push(request);
		switch (request.method) {
			case 'initialize': this.respond(request, createTestInitializeResult()); break;
			case 'github/repository/read': this.respond(request, { fullName: 'team/repo', defaultBranch: 'main', allowMergeCommit: true, allowSquashMerge: true, allowRebaseMerge: true, allowAutoMerge: false }); break;
			case 'github/issue/read':
				if (request.params.number === 9) { this.heldIssue = request; }
				else {
					const query = new URL(location.href).searchParams;
					this.respond(request, { issue: { number: 7, url: 'https://github.com/team/repo/issues/7', title: '<img src=x onerror=alert(1)>', state: query.get('issueState') ?? 'open', stateReason: query.get('issueReason') || undefined, labels: [], assignees: [], updatedAt: '2026-10-04T12:00:00Z' }, body: `**Issue details** ${'Long description '.repeat(30)}`, comments: [] });
				}
				break;
			case 'github/pullRequest/read': {
				const query = new URL(location.href).searchParams;
				const state = query.get('prState') ?? 'draft';
				this.respond(request, { number: 8, title: 'Fix GitHub links', body: 'Pull request details', url: 'https://github.com/team/repo/pull/8', state: state === 'merged' || state === 'closed' ? 'closed' : 'open', draft: state === 'draft', mergedAt: state === 'merged' ? '2026-10-06T00:00:00Z' : null, headCommit: sha, headBranch: 'feature/links', headRepository: query.has('deletedSource') ? null : 'contributor/fork', baseBranch: 'main', mergeable: query.has('conflicts') ? false : null, autoMerge: false });
				break;
			}
			case 'github/pullRequest/checks': this.heldChecks = request; break;
			case 'github/commit/read': this.respond(request, { sha, url: `https://github.com/team/repo/commit/${sha}`, message: 'Improve links\n\nCommit description', author: 'Alex', committedAt: '2026-10-04T12:00:00Z', additions: 12, deletions: 3 }); break;
			case 'github/cancel': this.respond(request, { status: 'requested' }); break;
			default: throw new Error(`Unexpected GitHub request: ${request.method}`);
		}
	}
	private respond(request: Request, result: unknown): void { this.emit(WEB_APP_SERVER_FRAME_EVENT, { frame: JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) }); }
	public releaseChecks(outcome: 'success' | 'failure' | 'mixed' | 'pending' = 'success'): void {
		if (!this.heldChecks) { throw new Error('No pending checks'); }
		const unreportedRequiredChecks = outcome === 'mixed' || outcome === 'pending' ? ['gate'] : undefined;
		this.respond(this.heldChecks, { status: outcome === 'mixed' ? 'failure' : outcome, unreportedRequiredChecks });
		this.heldChecks = undefined;
	}
	public releaseIssue(): void {
		if (!this.heldIssue) { throw new Error('No pending issue'); }
		this.respond(this.heldIssue, { issue: { number: 9, url: 'https://github.com/team/repo/issues/9', title: 'Old private issue', state: 'closed', labels: [], assignees: [], updatedAt: '2026-10-04T12:00:00Z' }, body: 'Old private body', comments: [] });
		this.heldIssue = undefined;
	}
}

const resources = new DisposableStore();
if (new URL(location.href).searchParams.get('locale') === 'zh-CN') {
	setNlsMessages('zh-CN', productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!.bundles);
}
const services = resources.add(new InstantiationService());
services.registerSingleton(ISessionSummaryHoverService, () => services.createInstance(SessionSummaryHoverService));
services.registerInstance(ILoggerService, resources.add(new NullLoggerService()));
services.registerInstance(IStorageService, resources.add(new BrowserStorageService({ ownerWindow: window, workspaceId: 'github-fixture', flushInterval: 0 })));
const theme = resources.add(new TestThemeService(darkColorTheme));
services.registerInstance(IThemeService, theme);
registerCodeEditorServices(services);
const transport = new GitHubTransport();
const client = new AppServerProtocolClient(transport);
resources.add(toDisposable(() => client.dispose()));
await client.connect();
services.registerInstance(IGitHubService, new AppServerGitHubService(client));
const accounts = resources.add(new Emitter<AccountState>());
services.registerInstance(IAccountService, { _serviceBrand: undefined, readRateLimits: async () => { throw new Error('Unexpected subscription limit query'); }, onDidChangeAccounts: accounts.event, onDidCompleteLogin: Event.None, read: async () => ({ revision: 1n, accounts: [] }), startLogin: async () => { throw new Error('Use GitHub connection'); }, cancelLogin: async () => { }, logout: async () => { } });
services.registerInstance(IGitHubConnectionService, { _serviceBrand: undefined, isConnecting: false, connect: async () => { }, cancel: async () => { } });
const host = resources.add(WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, [GitHubLinkPresentationContribution.ID]));
host.advance(WorkbenchPhase.BlockRestore);
resources.add(bindTestColorTheme(theme, document.body));
const opener = services.get(IOpenerService);
const opened: string[] = [];
opener.setDefaultExternalOpener({ openExternal: async href => { opened.push(href); return true; } });
const container = document.createElement('main');
container.style.height = '600px';
container.style.display = 'flex';
container.style.flexDirection = 'column';
document.body.append(container);
services.registerInstance(ILayoutService, resources.add(new BrowserLayoutService({ root: container })));
const widget = resources.add(services.createInstance(ChatListWidget, container, { onDidRequestLink: (target: string) => { void opener.open(target, { openExternal: true, fromUserGesture: true }); } }));
widget.setVisible(true);
const render = (text: string): void => widget.render([{ id: 'message', type: 'agentMessage', text, transient: false }]);
render(`[Repo](https://github.com/team/repo) [Issue](https://github.com/team/repo/issues/7) [PR](https://github.com/team/repo/pull/8) [Commit](https://github.com/team/repo/commit/${sha})`);
if (new URL(location.href).searchParams.has('cowork')) {
	const markdown = resources.add(renderMarkdown({ value: '[PR](https://github.com/team/repo/pull/8)' }, {
		ownerDocument: document,
		actionHandler: target => { void opener.open(target, { openExternal: true }); }
	}));
	markdown.element.classList.add('cowork-test-message');
	container.append(markdown.element);
	resources.add(services.createInstance(ChatMarkdownDecorationsRenderer, markdown.element, (href: string) => { void opener.open(href); }, undefined));
}
window.ashGitHubIntegration = {
	requests: transport.requests, opened, releaseChecks: outcome => transport.releaseChecks(outcome), releaseIssue: () => transport.releaseIssue(),
	render, replaceAccount: () => accounts.fire({ revision: 2n, accounts: [] }),
	theme: name => theme.setColorTheme(name === 'light' ? lightColorTheme : highContrastDarkColorTheme),
	setVerbosity: value => services.get(IConfigurationService).updateValue(AccessibilityVerbositySettingId.GitHub, value),
	accessibleContent: type => {
		const implementation = AccessibleViewRegistry.getImplementations().find(candidate => candidate.name === `github.${type}`)!;
		return implementation.getProvider(services)!.provideContent();
	},
	dispose: () => resources.dispose(),
};
window.addEventListener('pagehide', () => resources.dispose(), { once: true });
declare global {
	interface Window {
		ashGitHubIntegration: { requests: Request[]; opened: string[]; releaseChecks(outcome?: 'success' | 'failure' | 'mixed' | 'pending'): void; releaseIssue(): void; render(text: string): void; replaceAccount(): void; theme(name: 'light' | 'highContrast'): void; setVerbosity(value: boolean): Promise<void>; accessibleContent(type: AccessibleViewType): string; dispose(): void; };
	}
}
