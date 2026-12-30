import '../../../github/browser/githubPlugin.contribution.js';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { setARIAContainer } from '../../../../../base/browser/ui/aria/aria.js';
import { promiseWithResolvers } from '../../../../../base/common/async.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { ExtensionUiTarget, type ExtensionsInstalledPackage, type ExtensionsPackageDetails, type IExtensionManagementService } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IAccountService, type AccountState } from '../../../../../platform/accounts/common/accountService.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { type ConnectorView, IConnectorService } from '../../../../../platform/connectors/common/connectorService.js';
import { type IActionPromptOptions, IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IGitHubService, type GitHubAccount } from '../../../../../platform/github/common/githubService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IGitHubConnectionService } from '../../../../services/accounts/common/gitHubConnectionService.js';
import { TestNotificationService } from '../../../../services/notification/test/common/testNotificationService.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { createTestLanguageModelToolsService } from '../../../chat/test/common/tools/testLanguageModelToolsService.js';
import type { IMcpServerStatusService } from '../../../../../platform/mcp/common/mcpServerStatusService.js';
import { ExtensionsInput, ExtensionsInputSource } from '../../common/extensionsInput.js';
import { PluginConnections, registerLocalPluginConnection } from '../../browser/agentPluginEditor/pluginConnections.js';
import { getConnectorActions, getHiddenMcpServerIds } from '../../browser/extensionsActions.js';
import { builtInPluginRegistry } from '../../browser/agentPluginEditor/builtInPluginRegistry.js';
import { getBuiltInAgentPlugin } from '../../browser/agentPluginEditor/agentPluginItems.js';
import { PluginConnectors } from '../../browser/agentPluginEditor/pluginConnectors.js';
import { builtInPluginConnector, marketplacePluginConnectors } from '../../browser/agentPluginEditor/pluginConnectorSources.js';

test('the account-backed GitHub server has no second connection entry', () => {
	const hidden = getHiddenMcpServerIds([], undefined);
	assert.ok(hidden.has('builtin:ash.github:mcp:github'));
	assert.ok(!hidden.has('user:mcp:github'));
});

test('GitHub plugin connector tracks GitHub.com accounts, login actions and its own tool set', async () => {
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	using aria = setARIAContainer(window.document.body);
	const parent = window.document.createElement('main');
	window.document.body.append(parent);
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
		_serviceBrand: undefined,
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
	const connector = { accountProvider: 'github', apiUrl: 'https://api.github.com', toolSet: 'core.github', mcp } as const;
	const mount = async (state: { enabled: boolean; connectorId?: string; }) => {
		const item = await builtInPluginConnector(connector, constObservable({ id: 'ash.github', running: true, ...state }), 'GitHub', Lxicon.github, services.get(IConnectorService), services);
		assert.ok(item);
		return services.createInstance(PluginConnectors).mount(parent, [item]);
	};
	using card = await mount({ enabled: true });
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
	assert.equal(signIn.textContent, 'Pending sign-in');
	assert.equal(signIn.querySelector('img'), null);
	assert.equal(parent.querySelectorAll('.extension-connector').length, 1);
	assert.deepEqual(Array.from(parent.querySelectorAll('dt'), item => item.textContent), ['API URL', 'Tools', 'Status']);
	const copies = parent.querySelectorAll<HTMLButtonElement>('.extension-connector-address button');
	copies[0].click();
	await setImmediate();
	assert.equal(copies.length, 1);
	assert.deepEqual(actions, ['connect', 'cancel', 'connect', 'github', user.id, connector.apiUrl]);
	assert.equal(action.textContent, 'Connect');
	assert.equal(parent.querySelector('dl')?.hidden, false);
	assert.deepEqual(Array.from(parent.querySelectorAll('.extension-connector-address > span'), item => item.textContent), [connector.apiUrl]);
	assert.equal(catalogReads, 0);
	card.dispose();
	const lastRead = reads;
	changes.fire(state);
	await setImmediate();
	assert.equal(reads, lastRead);
	assert.equal(parent.childElementCount, 0);

	// On a host without the account service the very same row manages the selected connector.
	const fallback = { enabled: true, connectorId: mcp.connectorId };
	using remote = await mount(fallback);
	await setImmediate();
	assert.equal(parent.querySelectorAll('dt').length, 3);
	assert.equal(parent.querySelector('.extension-connector-address > span')?.textContent, mcp.url);
	assert.equal(parent.querySelector('.extension-connector-account')?.textContent, 'MCP account');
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
		using inactive = await mount(unavailable);
		await setImmediate();
		assert.equal(parent.querySelector<HTMLButtonElement>('.extension-connector-row button')!.disabled, true);
		assert.equal(reads, lastRead);
		assert.equal(catalogReads, 1);
	}

	connected = false;
	using signedOut = await mount(fallback);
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

test('a disabled connector ignores delayed tool reads and keeps its disclosure across re-enablement', async () => {
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	using services = new InstantiationService();
	using notifications = new TestNotificationService();
	const pending = promiseWithResolvers<void>();
	let reads = 0;
	using catalog = createTestLanguageModelToolsService({
		isAvailable: true,
		async read() {
			if (++reads === 1) { await pending.promise; }
			return {
				tools: [{ name: 'search', description: '', source: 'extension', exposure: 'direct', authority: 'productService', sourceDetails: [] }],
				sourceGroups: [], toolSets: [{ id: 'core.library', tools: ['search'] }],
			};
		},
	});
	services.registerInstance(ILanguageModelToolsService, catalog);
	services.registerInstance(IConnectorService, {} as IConnectorService);
	services.registerInstance(IDialogService, {} as IDialogService);
	services.registerInstance(IClipboardService, {} as IClipboardService);
	services.registerInstance(INotificationService, notifications);
	const enabled = observableValue('enabled', false);
	const parent = window.document.body;
	using panel = services.createInstance(PluginConnectors).mount(parent, [{
		name: 'Library', icon: Lxicon.folder, tools: { kind: 'capability', id: 'core.library', enabled },
	}]);
	const tools = parent.querySelector('.extension-connector-tools')!;
	assert.equal(reads, 0);
	enabled.set(true);
	assert.equal(reads, 1);
	enabled.set(false);
	pending.resolve();
	await setImmediate();
	assert.equal(tools.textContent, 'Enable the plugin to use its tools.');
	enabled.set(true);
	await setImmediate();
	const details = tools.querySelector('details')!;
	details.open = true;
	enabled.set(false);
	enabled.set(true);
	await setImmediate();
	assert.equal(tools.querySelector('details'), details);
	assert.ok(details.open);
	assert.equal(tools.querySelector('div')?.textContent, 'search');
});

const installation: ExtensionsInstalledPackage = {
	installationId: 'installed:linear', package: { id: 'ash.linear@ash', version: '1.1.3', digest: 'a'.repeat(64) },
	state: 'installed',
	capabilities: [
		{ kind: 'connector', id: 'team', reference: { id: 'account:team' }, contractVersion: '1', permissions: [], authenticationProvider: 'team' },
		{ kind: 'connector', id: 'other', reference: { id: 'account:other' }, contractVersion: '1', permissions: [], authenticationProvider: 'other' },
		{ kind: 'mcp', id: 'linear', reference: { id: 'server' }, contractVersion: '1', permissions: [], authenticationProvider: null },
	],
};

const team: ConnectorView = {
	id: 'marketplace:ash.linear@ash:connector:team', displayName: 'Team', description: '',
	mcpDeclarationId: 'marketplace:ash.linear@ash:mcp:linear', mcpServerId: 'runtime:team',
	state: { status: 'disconnected' }, enabled: false, connectionGeneration: 4,
	canConnectOAuth: true, canConnectApiToken: false, oauthMethods: ['browser'],
	canDisconnect: false, canRefreshOAuth: false, canRevokeOAuth: false,
};

test('Connector actions keep refresh, sign-out and connection enablement distinct and ignore replaced details', async () => {
	const calls: unknown[] = [];
	const connectors = {
		refreshOAuth: async entry => { calls.push(['refresh', entry.id]); },
		revokeOAuth: async (entry, generation) => { calls.push(['revoke', entry.id, generation]); },
		setEnabled: async (entry, generation, enabled) => { calls.push(['enable', entry.id, generation, enabled]); },
		connectOAuth: async (entry, generation) => { calls.push(['oauth', entry.id, generation]); },
	} as Partial<IConnectorService> as IConnectorService;
	let current = true;
	const dialogs = {
		prompt: async <T>(options: IActionPromptOptions<T>) => {
			assert.ok(options.buttons);
			current = false;
			return { result: await options.buttons[0].run({}) };
		},
	} as Partial<IDialogService> as IDialogService;
	const account = { id: 'one', displayName: 'Ada' };
	const connected: ConnectorView = {
		...team, enabled: true, state: { status: 'connected', account }, canConnectOAuth: false,
		canDisconnect: true, canRefreshOAuth: true, canRevokeOAuth: true,
	};
	const actions = getConnectorActions(connectors, dialogs, connected, 7, () => current);
	assert.deepEqual(actions.detailActions.map(action => action.label), ['Refresh', 'Sign out']);
	for (const action of actions.detailActions) { await action.run(); }
	await actions.run?.();
	await getConnectorActions(connectors, dialogs, { ...connected, enabled: false }, 8, () => current).run?.();
	const expired: ConnectorView = { ...team, state: { status: 'reauthorizationRequired', account } };
	await getConnectorActions(connectors, dialogs, expired, 9, () => current).run?.();
	const pending = getConnectorActions(connectors, dialogs, { ...expired, canConnectApiToken: true }, 10, () => current);
	assert.equal(await pending.run?.(), false);
	assert.deepEqual(calls, [
		['refresh', team.id], ['revoke', team.id, 7], ['enable', team.id, 7, false], ['enable', team.id, 8, true], ['oauth', team.id, 9],
	]);
});

function extensionReader(released: string[], url: string, installationId = installation.installationId): IExtensionManagementService {
	return {
		acquireCapability: async id => ({
			lease: { id: 'lease', installationId, capability: { id } },
			spec: { kind: 'mcp', contractVersion: '1', transport: { type: 'streamableHttp', url }, networkHosts: [] },
		}),
		releaseCapability: async id => { released.push(id); },
	} as Partial<IExtensionManagementService> as IExtensionManagementService;
}

test('a local connector shows application status independently of MCP processes in Customize', async () => {
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	using services = new InstantiationService();
	using notifications = new TestNotificationService();
	using tools = createTestLanguageModelToolsService();
	services.registerInstance(ILanguageModelToolsService, tools);
	services.registerInstance(IConnectorService, {} as IConnectorService);
	services.registerInstance(IDialogService, {} as IDialogService);
	services.registerInstance(IClipboardService, {} as IClipboardService);
	services.registerInstance(INotificationService, notifications);
	const entry: ExtensionsInstalledPackage = {
		...installation,
		capabilities: [
			{ kind: 'connector', id: 'test-local', reference: { id: 'local' }, contractVersion: '1', permissions: [], authenticationProvider: null },
			{ kind: 'mcp', id: 'local', reference: { id: 'local-server' }, contractVersion: '1', permissions: [], authenticationProvider: null },
			{ kind: 'mcp', id: 'other', reference: { id: 'other-server' }, contractVersion: '1', permissions: [], authenticationProvider: null },
		],
	};
	let status: 'connected' | 'disconnected' | 'unavailable' = 'disconnected';
	registerLocalPluginConnection('test-local', async (_accessor, current) => {
		assert.equal(current, entry);
		return {
			name: 'Local', status, run: async () => { },
			serverId: 'marketplace:ash.linear@ash:mcp:local',
		};
	});
	let reads = 0;
	const connections = new PluginConnections(services, { ...extensionReader([], ''), getPackageIcon: async () => undefined }, {
		list: async () => { reads++; return { generation: 1, packageIssues: new Map(), connectors: [] }; },
	} as Partial<IConnectorService> as IConnectorService, { isAvailable: false } as IMcpServerStatusService);
	using input = new ExtensionsInput({ ...entry.package, packageType: 'plugin', displayName: 'Plugin', description: '' }, entry.installationId);
	const controller = new AbortController();
	const resolve = (target = ExtensionUiTarget.Agents) => connections.resolve({ source: ExtensionsInputSource.Registry, installation: entry, enabled: true }, input, {
		target, sessionId: undefined, signal: controller.signal, isCurrent: () => !controller.signal.aborted,
		open: async () => { }, refresh: async () => { },
	});
	for (const [state, label, text] of [['disconnected', 'Connect', 'Pending connection'], ['connected', 'Disconnect', 'Connected'], ['unavailable', 'Connect', 'Unavailable']] as const) {
		status = state;
		const feature = await resolve();
		assert.ok(feature?.overview);
		assert.equal(feature.section, undefined);
		const parent = window.document.body;
		using panel = feature.overview.mount(parent);
		const button = parent.querySelector<HTMLButtonElement>('.extension-connector-row button')!;
		assert.equal(button.textContent, label);
		assert.equal(button.disabled, state === 'unavailable');
		assert.equal(parent.querySelector('dt')?.textContent, 'Status');
		assert.equal(parent.querySelector('.extension-connector-account')?.textContent, text);
		const cards = parent.querySelectorAll('.extension-connector');
		assert.equal(cards.length, 2);
		assert.equal(cards[0]!.querySelector('.extension-connector-tools'), null);
		assert.equal(cards[1]!.querySelector('.extension-connector-name')?.textContent, 'other');
		assert.equal(cards[1]!.querySelectorAll('button').length, 1);
	}
	assert.equal(reads, 0);
	assert.deepEqual((await resolve(ExtensionUiTarget.IDE))?.section?.rows.map(row => row.label), ['other']);
	const stale = resolve();
	controller.abort();
	assert.equal(await stale, undefined);
	assert.equal(reads, 1);
});

test('a standalone MCP server previews without activation and switches to its own runtime tools', async () => {
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	using services = new InstantiationService();
	using notifications = new TestNotificationService();
	const parent = window.document.body;
	const pkg = { id: 'sample.search@source', version: '1.2.3', digest: 'c'.repeat(64) };
	const summary = { ...pkg, packageType: 'plugin', displayName: 'Search', description: '' };
	using input = new ExtensionsInput(summary);
	const serverId = 'marketplace:sample.search@source:mcp:public';
	const capability = { kind: 'mcp' as const, id: 'public', contractVersion: '1', permissions: [], authenticationProvider: null };
	const installed = { installationId: 'search', package: pkg, state: 'installed' as const, capabilities: [{ ...capability, reference: { id: 'server' } }] };
	const details = {
		...summary, package: pkg, license: '', source: 'official' as const, upstream: null,
		capabilities: [{ ...capability, mcpPreview: { apiUrl: 'https://api.example.org', mcpUrl: null, hosting: 'local', connectors: {}, tools: ['offline_preview'] } }],
	};
	let toolReads = 0;
	let statusReads = 0;
	using tools = createTestLanguageModelToolsService({
		isAvailable: true,
		read: async () => {
			toolReads++;
			return {
				tools: ['live', 'hidden', 'unrelated'].map(name => ({
					name, description: '', source: 'mcp', exposure: name === 'hidden' ? 'hidden' : 'direct', authority: 'productService', sourceDetails: [],
				})),
				sourceGroups: [
					{ id: 'other', source: 'mcp', sourceId: serverId + '-other', tools: ['unrelated'] },
					{ id: 'public', source: 'mcp', sourceId: serverId, tools: ['live', 'hidden'] },
				],
			};
		},
	});
	services.registerInstance(ILanguageModelToolsService, tools);
	services.registerInstance(IConnectorService, {} as IConnectorService);
	services.registerInstance(IDialogService, {} as IDialogService);
	services.registerInstance(IClipboardService, {} as IClipboardService);
	services.registerInstance(INotificationService, notifications);
	const reader = { getPackageIcon: async () => undefined } as Partial<IExtensionManagementService> as IExtensionManagementService;
	const connections = new PluginConnections(services, reader, {} as IConnectorService, {
		_serviceBrand: undefined,
		isAvailable: true, read: async () => {
			statusReads++;
			return {
				catalogGeneration: 1, servers: [{
					id: serverId, displayName: 'public', httpOrigin: null, state: { status: 'connected' }, catalogGeneration: 1, connectionGeneration: 1, toolCount: 1,
				}]
			};
		},
	});
	const render = async (installation?: ExtensionsInstalledPackage, enabled = true, release: ExtensionsPackageDetails = details) => {
		const feature = await connections.resolve({ source: ExtensionsInputSource.Registry, installation, details: release, enabled }, input, {
			target: ExtensionUiTarget.Agents, sessionId: undefined, signal: new AbortController().signal,
			isCurrent: () => true, open: async () => { }, refresh: async () => { },
		});
		assert.ok(feature?.overview);
		assert.equal(feature.section, undefined);
		using panel = feature.overview.mount(parent);
		await setImmediate();
		assert.equal(parent.querySelectorAll('.extension-connector').length, 1);
		assert.equal(parent.querySelectorAll('.extension-connector-row button').length, 1);
		assert.deepEqual([...parent.querySelectorAll('.extension-connector-address > span')].map(node => node.textContent),
			release === details ? ['https://api.example.org'] : []);
		assert.equal(parent.querySelector('.extension-connector-name')?.textContent, 'Search');
		return [parent.querySelector('.extension-connector-account')?.textContent, parent.querySelector('.extension-connector-tools div')?.textContent];
	};
	const legacy = { ...details, capabilities: [capability] };
	assert.deepEqual(await render(undefined, true, legacy), ['Not installed', undefined]);
	assert.deepEqual(await render(), ['Not installed', 'offline_preview']);
	assert.deepEqual(await render(installed, false), ['Disabled', 'offline_preview']);
	assert.deepEqual(await render({ ...installed, state: 'pendingRemoval' }), ['Removal pending', 'offline_preview']);
	assert.equal(statusReads, 0);
	assert.equal(toolReads, 0);
	assert.deepEqual(await render(installed), ['Connected', 'live']);
	assert.equal(statusReads, 1);
	assert.equal(toolReads, 1);
});

test('declared connectors keep their order and only exact installed bindings supply actions', async () => {
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	using services = new InstantiationService();
	using notifications = new TestNotificationService();
	using tools = createTestLanguageModelToolsService();
	const released: string[] = [];
	let reads = 0;
	let localReads = 0;
	registerLocalPluginConnection('test-offline', async () => { localReads++; throw new Error('Offline'); });
	const entry: ExtensionsInstalledPackage = {
		...installation,
		capabilities: [...installation.capabilities, {
			kind: 'connector', id: 'test-offline', reference: { id: 'offline' }, contractVersion: '1', permissions: [], authenticationProvider: null,
		}],
	};
	const connectors = {
		list: async () => {
			if (++reads === 2) { throw new Error('Offline'); }
			return {
				generation: 1, packageIssues: new Map(), connectors: [
					{ ...team, id: 'marketplace:ash.linear@other:connector:other' }, team,
				]
			};
		},
	} as Partial<IConnectorService> as IConnectorService;
	services.registerInstance(IConnectorService, connectors);
	services.registerInstance(IDialogService, {} as IDialogService);
	services.registerInstance(IClipboardService, {} as IClipboardService);
	services.registerInstance(INotificationService, notifications);
	services.registerInstance(ILanguageModelToolsService, tools);
	const reader = { ...extensionReader(released, 'https://mcp.linear.app/mcp'), getPackageIcon: async () => undefined };
	const connections = new PluginConnections(services, reader, connectors, { isAvailable: false } as IMcpServerStatusService);
	const summary = { ...installation.package, packageType: 'plugin', displayName: 'Linear', description: '' };
	using input = new ExtensionsInput(summary);
	const details = {
		...summary, package: entry.package, license: '', source: 'official' as const, upstream: null,
		capabilities: entry.capabilities.map(item => item.kind === 'mcp' ? {
			...item, mcpPreview: { apiUrl: 'https://api.example.org', mcpUrl: 'https://example.org/mcp', hosting: 'linear_hosted', connectors: { team: 'team' }, tools: ['search', 'list'] },
		} : item),
	};
	const parent = window.document.body;
	const render = async (installed?: ExtensionsInstalledPackage, enabled = true) => {
		const feature = await connections.resolve({ source: ExtensionsInputSource.Registry, installation: installed, details, enabled }, input, {
			target: ExtensionUiTarget.Agents, sessionId: undefined, signal: new AbortController().signal,
			isCurrent: () => true, open: async () => { }, refresh: async () => { },
		});
		assert.ok(feature?.overview);
		using panel = feature.overview.mount(parent);
		return [...parent.querySelectorAll('.extension-connector')].map(card => [
			card.querySelector('.extension-connector-name')?.textContent,
			card.querySelector('.extension-connector-account')?.textContent,
			card.querySelector<HTMLButtonElement>('.extension-connector-row button')?.disabled,
		]);
	};
	const preview = async () => {
		const feature = await connections.resolve({ source: ExtensionsInputSource.Registry, installation: entry, details, enabled: false }, input, {
			target: ExtensionUiTarget.Agents, sessionId: undefined, signal: new AbortController().signal,
			isCurrent: () => true, open: async () => { }, refresh: async () => { },
		});
		using panel = feature!.overview!.mount(parent);
		return [...parent.querySelectorAll('.extension-connector-address > span, .extension-connector-tools div')].map(node => node.textContent);
	};
	assert.deepEqual(await preview(), ['https://example.org/mcp', 'list, search']);
	for (const change of [{ version: '2.0.0' }, { id: 'ash.linear@other' }, { digest: 'b'.repeat(64) }]) {
		details.package = { ...entry.package, ...change };
		assert.deepEqual(await preview(), []);
	}
	details.package = entry.package;
	const inactive = (status: string) => ['team', 'other', 'test-offline'].map(id => [id, status, true]);
	assert.deepEqual(await render(), inactive('Install the plugin to connect.'));
	assert.deepEqual(await render({ ...entry, state: 'pendingRemoval' }), inactive('Removal pending'));
	assert.deepEqual(await render(entry, false), inactive('Disabled'));
	assert.equal(reads, 0);
	assert.equal(localReads, 0);
	assert.deepEqual(released, []);
	assert.deepEqual(await render(entry), [['Team', 'Pending sign-in', false], ['other', 'Unavailable', true], ['test-offline', 'Unavailable', true]]);
	assert.equal(localReads, 1);
	assert.deepEqual(await render(entry), inactive('Unavailable'));
	assert.deepEqual(released, ['lease']);
});

test('marketplace cards share a heading and declaration, with independent account actions and exact MCP tool groups', async () => {
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	using services = new InstantiationService();
	const parent = window.document.body;
	const released: string[] = [];
	const other = { ...team, displayName: 'Other', id: 'marketplace:ash.linear@ash:connector:other', mcpServerId: 'runtime:other', canConnectApiToken: true };
	const catalog = {
		generation: 9, packageIssues: new Map(), connectors: [
			team, other,
			{ ...team, id: 'marketplace:ash.linear@other:connector:team' },
			{ ...team, mcpDeclarationId: 'marketplace:ash.linear@other:mcp:linear' },
		],
	};
	const reader = extensionReader(released, 'https://mcp.linear.app/mcp');
	const cards = await marketplacePluginConnectors(installation, catalog, reader);
	assert.equal(cards.length, 2);
	assert.deepEqual(released, ['lease']);
	const actions: unknown[] = [];
	services.registerInstance(IConnectorService, {
		connectOAuth: async (entry, revision) => { actions.push([entry.id, revision]); },
		connectApiToken: async (entry, revision) => { actions.push([entry.id, revision]); },
	} as Partial<IConnectorService> as IConnectorService);
	const pending = promiseWithResolvers<{ confirmed: boolean; values: string[]; }>();
	services.registerInstance(IDialogService, {
		prompt: async <T>(options: IActionPromptOptions<T>) => {
			assert.ok(options.buttons);
			return { result: await options.buttons[1].run({}) };
		},
		input: async () => pending.promise,
	} as Partial<IDialogService> as IDialogService);
	services.registerInstance(IClipboardService, { writeText: async () => { } } as Partial<IClipboardService> as IClipboardService);
	using notifications = new TestNotificationService();
	services.registerInstance(INotificationService, notifications);
	using tools = createTestLanguageModelToolsService({
		isAvailable: true,
		read: async () => ({
			tools: ['search', 'list', 'hidden'].map(name => ({
				name, description: '', source: 'mcp', exposure: name === 'hidden' ? 'hidden' : 'direct', authority: 'productService', sourceDetails: [],
			})),
			sourceGroups: [
				{ id: 'team', source: 'mcp', sourceId: 'runtime:team', tools: ['search', 'hidden'] },
				{ id: 'other', source: 'mcp', sourceId: 'runtime:other', tools: ['list'] },
			],
		}),
	});
	services.registerInstance(ILanguageModelToolsService, tools);
	using panel = services.createInstance(PluginConnectors).mount(parent, cards);
	await setImmediate();
	assert.equal(parent.querySelectorAll('h2').length, 1);
	assert.deepEqual([...parent.querySelectorAll('.extension-connector-tools div')].map(el => el.textContent), ['search', 'list']);
	assert.deepEqual([...parent.querySelectorAll('.extension-connector-name')].map(el => el.textContent), ['Team', 'Other']);
	assert.equal(parent.querySelectorAll(`.extension-connector-row > .ash-icon-${Lxicon.extensions.id}`).length, 2);
	const [first, second] = parent.querySelectorAll<HTMLButtonElement>('.extension-connector-row button:first-of-type');
	first.click();
	await setImmediate();
	assert.deepEqual(actions, [[team.id, 9]]);
	second.click();
	await setImmediate();
	assert.equal(second.disabled, true);
	panel.dispose();
	pending.resolve({ confirmed: true, values: ['id', 'name', 'test'] });
	await setImmediate();
	assert.deepEqual(actions, [[team.id, 9]]);
	assert.equal(parent.childElementCount, 0);
});

test('marketplace addresses omit private or unrelated data and always release the selected capability', async () => {
	const catalog = { generation: 1, packageIssues: new Map(), connectors: [team] };
	const released: string[] = [];
	for (const url of ['https://user@example.test/', 'https://example.test/?key=value', 'https://example.test/#link', 'file:///path', 'http://example.test/']) {
		const [item] = await marketplacePluginConnectors(installation, catalog, extensionReader(released, url));
		assert.equal(item.url, undefined);
	}
	const reader = extensionReader(released, 'https://other.example.test/', 'another-installation');
	assert.equal((await marketplacePluginConnectors(installation, catalog, reader))[0].url, undefined);
	assert.equal(released.length, 6);
	assert.deepEqual(await marketplacePluginConnectors({ ...installation, state: 'pendingRemoval' }, catalog, reader), []);
	assert.deepEqual(await marketplacePluginConnectors(installation, { ...catalog, packageIssues: new Map([[installation.package.id, 'missingService']]) }, reader), []);
	assert.equal(released.length, 6);
});

test('an account contribution is usable only by its registered built-in and registry identity', async () => {
	using services = new InstantiationService();
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	let released = false;
	const id = 'ash.library';
	builtInPluginRegistry.register({
		id, registryIds: ['marketplace.library@ash'], icon: Lxicon.folder,
		account: {
			id: 'library', mcpServerId: 'builtin:ash.library:mcp:team',
			bind: (_service, update) => {
				update({ label: 'Library', accountName: 'Ada' });
				return toDisposable(() => { released = true; });
			},
		},
	});
	const declaration = getBuiltInAgentPlugin({
		ashUiTargets: ['agents'],
		ashAgentPlugin: { connector: { accountProvider: 'library', toolSet: 'core.library', url: 'https://library.example.test' } },
	}, window.document)?.connector;
	assert.ok(declaration);
	const provider = { id, enabled: true, running: true };
	const catalog = { list: async () => assert.fail('a product account never reads the connector catalog') } as Partial<IConnectorService> as IConnectorService;
	const card = await builtInPluginConnector(declaration, constObservable(provider), 'Library', Lxicon.folder, catalog, services);
	assert.ok(card?.account?.kind === 'provider');
	const subscription = card.account.bind(account => assert.equal(account.accountName, 'Ada'));
	subscription.dispose();
	assert.equal(released, true);
	assert.equal(await builtInPluginConnector(declaration, constObservable({ ...provider, id: 'ash.github' }), 'Other', Lxicon.folder, catalog, services), undefined);
	assert.equal(builtInPluginRegistry.forRegistryId('marketplace.library@ash')?.id, id);
	assert.equal(builtInPluginRegistry.forRegistryId('marketplace.library@other'), undefined);
	assert.ok(getHiddenMcpServerIds([], undefined).has('builtin:ash.library:mcp:team'));
});

test('a catalog-backed built-in uses its own provider binding without a product account', async () => {
	using services = new InstantiationService();
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	const mcp = { connectorId: 'builtin:ash.library:connector:team', url: 'https://library.example.test/mcp' };
	const url = 'https://library.example.test';
	const plugin = getBuiltInAgentPlugin({
		ashUiTargets: ['agents'], ashAgentPlugin: { connector: { url, mcp } },
	}, window.document);
	assert.ok(plugin?.connector);
	const provider = { id: 'ash.library', enabled: true, running: true, connectorId: mcp.connectorId };
	const connector = { ...team, id: mcp.connectorId, mcpDeclarationId: 'builtin:ash.library:mcp:team' };
	const catalog = { connectors: [connector], generation: 33, packageIssues: new Map() };
	const service = { list: async () => catalog } as Partial<IConnectorService> as IConnectorService;
	const item = await builtInPluginConnector(plugin.connector, constObservable(provider), 'Library', plugin.icon, service, services);
	assert.equal(item?.name, 'Team');
	assert.equal(item?.url, mcp.url);
	assert.equal(item?.urlType, 'mcp');
	assert.deepEqual(item?.tools, { kind: 'mcp', id: 'runtime:team' });
	assert.deepEqual(item?.account, { kind: 'catalog', connector, generation: 33 });
	const other = await builtInPluginConnector(plugin.connector, constObservable({ ...provider, id: 'ash.other' }), 'Other', plugin.icon, service, services);
	assert.equal(other?.account, undefined);
	assert.equal(other?.url, undefined);
});
