import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { promiseWithResolvers } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { IAccountService, type AccountState } from '../../../../../platform/accounts/common/accountService.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IGitHubService, type GitHubAccount } from '../../../../../platform/github/common/githubService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IGitHubConnectionService } from '../../../../services/accounts/common/gitHubConnectionService.js';
import { TestNotificationService } from '../../../../services/notification/test/common/testNotificationService.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { createTestLanguageModelToolsService } from '../../../chat/test/common/tools/testLanguageModelToolsService.js';
import { GitHubPluginConnector } from '../../browser/agentPluginEditor/gitHubPluginConnector.js';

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
	let confirmed = false;
	services.registerInstance(IDialogService, { confirm: async () => ({ confirmed }) } as Partial<IDialogService> as IDialogService);
	services.registerInstance(IClipboardService, { writeText: async (text: string) => { actions.push(text); } } as IClipboardService);
	services.registerInstance(INotificationService, notifications);
	let name = 'github_pr_read';
	using catalog = createTestLanguageModelToolsService({
		isAvailable: true, onDidChangeTools: invalidated.event,
		read: async () => ({
			tools: [name, 'unrelated'].map(id => ({ name: id, description: id, source: 'extension', exposure: 'deferred', authority: 'productService', sourceDetails: [] })),
			sourceGroups: [], toolSets: [{ id: 'core.github', tools: [name] }],
		}),
	});
	services.registerInstance(ILanguageModelToolsService, catalog);
	const connector = { accountProvider: 'github', url: 'https://api.github.com', toolSet: 'core.github' } as const;
	using card = services.createInstance(GitHubPluginConnector, parent, connector, true);
	const action = parent.querySelector<HTMLButtonElement>('.extension-connector-row button')!;
	const row = parent.querySelector('.extension-connector-row')!;
	changes.fire(state);
	await setImmediate();
	initial.resolve([user]);
	await setImmediate();
	assert.doesNotMatch(row.textContent, /Not connected/);
	assert.equal(parent.querySelector('img'), null);
	assert.equal(parent.querySelector('.extension-connector-tools')?.textContent, name);
	name = 'github_issue_read';
	invalidated.fire();
	await setImmediate();
	assert.equal(parent.querySelector('.extension-connector-tools')?.textContent, name);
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
	const signIn = parent.querySelector('dd:last-child')!;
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
	parent.querySelector<HTMLButtonElement>('.extension-connector-address button')!.click();
	await setImmediate();
	assert.deepEqual(actions, ['connect', 'cancel', 'connect', 'github', user.id, connector.url]);
	assert.equal(action.textContent, 'Connect');
	assert.equal(parent.querySelector('dl')?.hidden, false);
	card.dispose();
	const lastRead = reads;
	changes.fire(state);
	assert.equal(reads, lastRead);
	assert.equal(parent.childElementCount, 0);
});
