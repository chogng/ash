import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { promiseWithResolvers } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IAccountService, type AccountState } from '../../../../../platform/accounts/common/accountService.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IConnectorService } from '../../../../../platform/connectors/common/connectorService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IGitHubService, type GitHubAccount } from '../../../../../platform/github/common/githubService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IGitHubConnectionService } from '../../../../services/accounts/common/gitHubConnectionService.js';
import { TestNotificationService } from '../../../../services/notification/test/common/testNotificationService.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { createTestLanguageModelToolsService } from '../../../chat/test/common/tools/testLanguageModelToolsService.js';
import { getHiddenMcpServerIds } from '../../browser/extensionsActions.js';
import { GitHubPluginConnector } from '../../browser/agentPluginEditor/gitHubPluginConnector.js';

test('the account-backed GitHub server has no second connection entry', () => {
	const hidden = getHiddenMcpServerIds([], undefined);
	assert.ok(hidden.has('builtin:ash.github:mcp:github'));
	assert.ok(!hidden.has('user:mcp:github'));
});

test('GitHub plugin connector tracks GitHub.com accounts, login actions and its own tool set', async () => {
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	const parent = window.document.body;
	using services = new InstantiationService();
	using changes = new Emitter<AccountState>();
	using invalidated = new Emitter<void>();
	using notifications = new TestNotificationService();
	const state = { revision: 1n, accounts: [] };
	const user: GitHubAccount = { id: '583231', login: 'octocat', host: 'github.com', status: 'ready', credentialRevision: 1n };
	const initial = promiseWithResolvers<readonly GitHubAccount[]>();
	let accounts = [{ ...user, host: 'enterprise.example' }];
	let reads = 0;
	let connecting = false;
	const actions: string[] = [];
	services.registerInstance(IAccountService, { onDidChangeAccounts: changes.event, onDidCompleteLogin: Event.None, logout: async (provider: string, id?: string) => { actions.push(provider, id!); accounts = []; } } as IAccountService);
	services.registerInstance(IGitHubService, {
		listAccounts: async () => ++reads === 1 ? initial.promise : accounts,
	} as Partial<IGitHubService> as IGitHubService);
	services.registerInstance(IGitHubConnectionService, {
		get isConnecting() { return connecting; },
		connect: async () => { connecting = true; actions.push('connect'); },
		cancel: async () => { connecting = false; actions.push('cancel'); },
	});
	const mcp = { connectorId: 'builtin:ash.github:connector:github', url: 'https://api.githubcopilot.com/mcp/' };
	const serverId = 'runtime:github';
	let catalogReads = 0;
	let connected = true;
	services.registerInstance(IConnectorService, {
		list: async () => {
			catalogReads++;
			return {
				generation: 7, packageIssues: new Map(), connectors: [{
					id: mcp.connectorId, mcpDeclarationId: 'builtin:ash.github:mcp:github',
					state: connected ? { status: 'connected', account: { id: 'one', displayName: 'MCP account' } } : { status: 'disconnected' },
					enabled: true, displayName: 'GitHub', mcpServerId: serverId, canConnectApiToken: !connected, canConnectOAuth: false,
					description: '', connectionGeneration: 1, oauthMethods: [], canDisconnect: connected, canRefreshOAuth: false, canRevokeOAuth: false,
				}]
			};
		},
		setEnabled: async (item, generation, enabled) => { actions.push(item.id, String(generation), String(enabled)); },
	} as Partial<IConnectorService> as IConnectorService);
	let confirmed = false;
	services.registerInstance(IDialogService, {
		confirm: async () => ({ confirmed }),
		input: async () => { actions.push('cancel-token'); return { confirmed: false }; },
	} as Partial<IDialogService> as IDialogService);
	services.registerInstance(IClipboardService, { writeText: async (text: string) => { actions.push(text); } } as IClipboardService);
	services.registerInstance(INotificationService, notifications);
	let name = 'github_pr_read';
	using catalog = createTestLanguageModelToolsService({
		isAvailable: true, onDidChangeTools: invalidated.event,
		read: async () => ({
			tools: [name, 'search_issues', 'hidden', 'unrelated'].map(id => ({
				name: id, description: id, source: id === name ? 'extension' : 'mcp',
				exposure: id === 'hidden' ? 'hidden' : 'deferred', authority: 'productService', sourceDetails: [],
			})),
			sourceGroups: [
				{ id: 'github', source: 'mcp', sourceId: serverId, tools: ['search_issues', 'hidden'] },
				{ id: 'other', source: 'mcp', sourceId: 'other:github', tools: ['unrelated'] },
			],
			toolSets: [{ id: 'core.github', tools: [name, 'search_issues', 'hidden'] }],
		}),
	});
	services.registerInstance(ILanguageModelToolsService, catalog);
	const connector = { accountProvider: 'github', url: 'https://api.github.com', toolSet: 'core.github', mcp } as const;
	using card = services.createInstance(GitHubPluginConnector, parent, connector, { enabled: true });
	const action = parent.querySelector<HTMLButtonElement>('.extension-connector-row button')!;
	const row = parent.querySelector('.extension-connector-row')!;
	changes.fire(state);
	await setImmediate();
	initial.resolve([user]);
	await setImmediate();
	assert.doesNotMatch(row.textContent, /Not connected/);
	assert.equal(parent.querySelector('img'), null);
	const tools = parent.querySelector('.extension-connector-tools')!;
	const toolDetails = tools.querySelector('details')!;
	const toolSummary = toolDetails.querySelector('summary')!;
	const chevron = toolSummary.querySelector<HTMLElement>('.ash-icon-chevron-right-compact')!;
	assert.equal(toolSummary.textContent, '2 tools');
	assert.equal(toolSummary.lastElementChild, chevron);
	assert.equal(chevron.getAttribute('aria-hidden'), 'true');
	assert.equal(toolDetails.open, false);
	assert.equal(tools.querySelector('div')?.textContent, 'github_pr_read, search_issues');
	chevron.click();
	assert.equal(toolDetails.open, true);
	name = 'github_issue_read';
	invalidated.fire();
	await setImmediate();
	assert.equal(toolDetails.open, true);
	assert.equal(tools.querySelector('div')?.textContent, 'github_issue_read, search_issues');
	toolSummary.click();
	assert.equal(toolDetails.open, false);
	action.click();
	await setImmediate();
	assert.equal(action.textContent, 'Cancel');
	action.click();
	await setImmediate();
	assert.equal(action.textContent, 'Connect');
	accounts = [{ ...user, status: 'unavailable' }];
	changes.fire(state);
	await setImmediate();
	assert.equal(action.textContent, 'Retry');
	accounts = [{ ...user, status: 'reauthenticationRequired' }, { ...user, login: 'second' }];
	action.click();
	await setImmediate();
	assert.equal(action.textContent, 'Reconnect');
	action.click();
	await setImmediate();
	assert.equal(action.textContent, 'Cancel');
	connecting = false;
	accounts = [user];
	changes.fire(state);
	await setImmediate();
	assert.doesNotMatch(row.textContent, /Connected|octocat/);
	const signIn = parent.querySelector('.extension-connector-account')!;
	assert.equal(signIn.textContent, 'octocat');
	const avatar = signIn.querySelector('img')!;
	assert.equal(avatar.src, 'https://avatars.githubusercontent.com/u/583231?s=40&v=4');
	assert.equal(avatar.alt, '');
	accounts = [{ ...user, id: '42', login: 'second' }];
	changes.fire(state);
	await setImmediate();
	assert.equal(signIn.textContent, 'second');
	const second = signIn.querySelector('img')!;
	assert.equal(second.src, 'https://avatars.githubusercontent.com/u/42?s=40&v=4');
	second.dispatchEvent(new window.Event('error'));
	assert.equal(signIn.querySelector('img'), null);
	assert.equal(signIn.textContent, 'second');
	accounts = [user];
	changes.fire(state);
	await setImmediate();
	assert.ok(signIn.querySelector('img'));
	assert.equal(action.textContent, 'Disconnect');
	action.click();
	await setImmediate();
	assert.equal(action.textContent, 'Disconnect');
	confirmed = true;
	action.click();
	await setImmediate();
	assert.equal(signIn.textContent, 'Required');
	assert.equal(signIn.querySelector('img'), null);
	assert.equal(parent.querySelectorAll('.extension-connector').length, 1);
	assert.deepEqual(Array.from(parent.querySelectorAll('dt'), item => item.textContent), ['Connector URL', 'MCP URL', 'Tools', 'Sign-in']);
	const copies = parent.querySelectorAll<HTMLButtonElement>('.extension-connector-address button');
	copies[0].click();
	await setImmediate();
	copies[1].click();
	await setImmediate();
	assert.deepEqual(actions, ['connect', 'cancel', 'connect', 'github', user.id, connector.url, mcp.url]);
	assert.equal(action.textContent, 'Connect');
	assert.equal(parent.querySelector('dl')?.hidden, false);
	assert.deepEqual(Array.from(parent.querySelectorAll('.extension-connector-address > span'), item => item.textContent), [connector.url, mcp.url]);
	assert.equal(catalogReads, 0);
	card.dispose();
	const lastRead = reads;
	changes.fire(state);
	await setImmediate();
	assert.equal(reads, lastRead);
	assert.equal(parent.childElementCount, 0);

	// On a host without the account service the very same row manages the selected connector.
	const fallback = { enabled: true, connectorId: mcp.connectorId };
	using remote = services.createInstance(GitHubPluginConnector, parent, connector, fallback);
	await setImmediate();
	assert.equal(parent.querySelectorAll('dt').length, 3);
	assert.equal(parent.querySelector('.extension-connector-address > span')?.textContent, mcp.url);
	assert.equal(parent.querySelector('.extension-connector-account')?.textContent, 'Connected · MCP account');
	const disconnect = parent.querySelector<HTMLButtonElement>('.extension-connector-row button')!;
	assert.equal(disconnect.textContent, 'Disconnect');
	disconnect.click();
	await setImmediate();
	assert.deepEqual(actions.slice(-3), [mcp.connectorId, '7', 'false']);
	changes.fire(state);
	await setImmediate();
	assert.equal(reads, lastRead);
	assert.equal(catalogReads, 1);
	remote.dispose();

	for (const unavailable of [{ ...fallback, enabled: false }, { ...fallback, connectorId: 'other' }]) {
		using inactive = services.createInstance(GitHubPluginConnector, parent, connector, unavailable);
		await setImmediate();
		assert.equal(parent.querySelector<HTMLButtonElement>('.extension-connector-row button')!.disabled, true);
		assert.equal(reads, lastRead);
		assert.equal(catalogReads, 1);
	}

	connected = false;
	using signedOut = services.createInstance(GitHubPluginConnector, parent, connector, fallback);
	await setImmediate();
	const signInButton = parent.querySelector<HTMLButtonElement>('.extension-connector-row button')!;
	assert.equal(signInButton.textContent, 'Connect with API token');
	signInButton.click();
	await setImmediate();
	assert.equal(actions.at(-1), 'cancel-token');
	assert.equal(signInButton.disabled, false);
	assert.equal(reads, lastRead);
	assert.equal(notifications.model.getNotifications().length, 0);
});
