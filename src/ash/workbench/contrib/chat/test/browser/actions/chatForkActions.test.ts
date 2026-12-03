import '../../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { suiteTeardown, test } from 'mocha';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { MenuId, MenusRegistry, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { IAgentThreadService } from '../../../../../../platform/agentHost/common/agentService.js';
import { CommandsRegistry } from '../../../../../../platform/commands/common/commands.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { IChatService } from '../../../../../services/chat/common/chatService.js';
import { IChatSessionNavigationService } from '../../../../../services/chat/common/chatSessionNavigationService.js';
import { registerChatExecuteActions } from '../../../browser/actions/chatExecuteActions.js';
import { ForkConversationAction, ForkConversationActionId } from '../../../browser/actions/chatForkActions.js';
import { ChatRequestActionContext } from '../../../browser/chat.js';

const executeActions = registerChatExecuteActions();
suiteTeardown(() => executeActions.dispose());

test('New Chat in Session is removed and Fork stays in the Command Palette rather than the title menu', () => {
	using resources = new DisposableStore();
	resources.add(registerAction2(ForkConversationAction));
	assert.equal(CommandsRegistry.getCommand('sessions.chatCompositeBar.addChat'), undefined);
	assert.equal(MenusRegistry.getMenuItems(MenuId.ChatTitle).some(item => 'command' in item && item.command.id === ForkConversationActionId), false);
	assert.equal(MenusRegistry.getMenuItems(MenuId.CommandPalette).some(item => 'command' in item && item.command.id === ForkConversationActionId), true);
});

function fixture(resources: DisposableStore) {
	const services = resources.add(new InstantiationService());
	services.registerInstance(IAccessibilityService, { status() { } } as unknown as IAccessibilityService);
	let active: { sessionId: string; threadId: string; } | undefined = { sessionId: 'source', threadId: 'original' };
	let revision = 0;
	const opened: unknown[] = [];
	const openedToSide: unknown[] = [];
	const requests: unknown[] = [];
	let finish = Promise.resolve();
	services.registerInstance(IChatSessionNavigationService, {
		get revision() { return revision; },
		getActiveConversation: () => active,
		openConversation: async (sessionId, threadId) => { opened.push({ sessionId, threadId }); },
		openSideConversation: async (sessionId, threadId) => { openedToSide.push({ sessionId, threadId }); },
	} as IChatSessionNavigationService);
	services.registerInstance(IChatService, {
		readThread: async () => ({ thread: { title: 'Original' } }),
		restoreCheckpoint: async (options: Parameters<IChatService['restoreCheckpoint']>[0]) => {
			requests.push(options);
			await finish;
			return { sessionId: options.sessionId, threadId: 'forked-thread' };
		},
		rewriteRequest: async (options: Parameters<IChatService['rewriteRequest']>[0]) => { requests.push(options); await finish; return { sessionId: options.sessionId, threadId: 'rewritten' }; },
	} as unknown as IChatService);
	services.registerInstance(IAgentThreadService, {
		fork: async options => { requests.push(options); await finish; return { sessionId: options.target === 'session' ? 'forked-session' : options.sessionId, threadId: 'forked-thread' }; },
	} as IAgentThreadService);
	return {
		services, opened, openedToSide, requests,
		run: (id: string, context?: unknown) => Promise.resolve(services.invokeFunction(CommandsRegistry.getCommand(id)!, context)),
		select: (selection: typeof active) => { active = selection; revision++; },
		delay: (promise: Promise<void>) => { finish = promise; },
	};
}

for (const window of ['IDE', 'Agents'] as const) {
	test(`${window} Fork opens the correct destination without sending and coalesces repeated clicks`, async () => {
		using resources = new DisposableStore();
		resources.add(registerAction2(window === 'IDE' ? ForkConversationAction : class extends ForkConversationAction { protected override readonly target = 'thread' as const; }));
		const f = fixture(resources);
		const pending = new DeferredPromise<void>();
		f.delay(pending.p);
		const first = f.run(ForkConversationActionId);
		const second = f.run(ForkConversationActionId);
		await Promise.resolve();
		assert.equal(f.requests.length, 1);
		await pending.complete();
		await Promise.all([first, second]);
		assert.deepEqual(f.requests, [{ sessionId: 'source', threadId: 'original', target: window === 'IDE' ? 'session' : 'thread', title: 'Forked: Original', commandId: (f.requests[0] as { commandId: string; }).commandId }]);
		assert.deepEqual(f.opened, [{ sessionId: window === 'IDE' ? 'forked-session' : 'source', threadId: 'forked-thread' }]);
	});
}

test('the checkpoint menu forks the exact Code request and rejects a retired or Chat row', async () => {
	using resources = new DisposableStore();
	resources.add(registerAction2(ForkConversationAction));
	const f = fixture(resources);
	const item = {
		id: 'second-request', type: 'userMessage' as const, text: 'Follow-up', transient: false,
		canForkBeforeRequest: true,
		requestSource: { sessionId: 'source', threadId: 'original', turnId: 'second-turn', itemId: 'second-request' },
	};
	const actions = document.createElement('div');
	using chat = new ChatRequestActionContext(item, actions, () => true, () => { }, undefined, 'chat');
	using retired = new ChatRequestActionContext(item, actions, () => false, () => { }, undefined, 'code');
	using code = new ChatRequestActionContext(item, actions, () => true, () => { }, undefined, 'code');
	await f.run(ForkConversationActionId, chat);
	await f.run(ForkConversationActionId, retired);
	assert.deepEqual(f.requests, []);
	await f.run(ForkConversationActionId, code);
	assert.deepEqual(f.requests, [{ sessionId: 'source', threadId: 'original', boundary: 'before', itemId: 'second-request', title: 'Forked: Original' }]);
	assert.deepEqual(f.opened, [{ sessionId: 'source', threadId: 'forked-thread' }]);
});

test('a History action keeps its source and a late Fork cannot replace a newer selection', async () => {
	using resources = new DisposableStore();
	resources.add(registerAction2(ForkConversationAction));
	const f = fixture(resources);
	const pending = new DeferredPromise<void>();
	f.delay(pending.p);
	f.select({ sessionId: 'other', threadId: 'other-thread' });
	const run = f.run(ForkConversationActionId, { sessionId: 'source', threadId: 'original' });
	await pending.complete();
	await run;
	assert.equal((f.requests[0] as { sessionId: string; }).sessionId, 'source');
	assert.deepEqual(f.opened, []);
});

test('message Fork keeps independent request boundaries and opens through the selected destination', async () => {
	using resources = new DisposableStore();
	resources.add(registerAction2(ForkConversationAction));
	const f = fixture(resources);
	const pending = new DeferredPromise<void>();
	f.delay(pending.p);
	const source = { sessionId: 'source', threadId: 'original' };
	const first = f.run(ForkConversationActionId, { ...source, beforeItemId: 'item-2', toSide: true });
	const duplicate = f.run(ForkConversationActionId, { ...source, beforeItemId: 'item-2', toSide: true });
	const second = f.run(ForkConversationActionId, { ...source, beforeItemId: 'item-3', toSide: false });
	await f.run(ForkConversationActionId, { ...source, beforeItemId: '' });
	assert.deepEqual(f.requests, ['item-2', 'item-3'].map(itemId => ({ ...source, itemId, boundary: 'before', title: 'Forked: Original' })));
	await pending.complete();
	await Promise.all([first, duplicate, second]);
	const result = { sessionId: 'source', threadId: 'forked-thread' };
	assert.deepEqual(f.opened, [result]);
	assert.deepEqual(f.openedToSide, [result]);
});

test('edited request opens its result only while its original conversation is selected', async () => {
	using resources = new DisposableStore();
	const f = fixture(resources);
	const options = { sessionId: 'source', threadId: 'original', turnId: 'turn', itemId: 'backend-item', text: 'Edited\nrequest', commandId: 'edit-command' };
	await f.run('workbench.action.chat.resendRequest', options);
	assert.deepEqual(f.requests, [options]);
	assert.deepEqual(f.opened, [{ sessionId: 'source', threadId: 'rewritten' }]);
	const pending = new DeferredPromise<void>();
	f.delay(pending.p);
	const run = f.run('workbench.action.chat.resendRequest', options);
	f.select({ sessionId: 'other', threadId: 'other' });
	await pending.complete();
	await run;
	assert.equal(f.opened.length, 1);
	await assert.rejects(f.run('workbench.action.chat.resendRequest', { ...options, itemId: '' }), /accepted request/);
	assert.equal(f.requests.length, 2);
});

for (const id of [ForkConversationActionId, 'workbench.action.chat.resendRequest']) {
	test(`${id} cannot open a late result after A-B-A navigation`, async () => {
		using resources = new DisposableStore();
		resources.add(registerAction2(ForkConversationAction));
		const f = fixture(resources);
		const pending = new DeferredPromise<void>();
		f.delay(pending.p);
		const context = id === 'workbench.action.chat.resendRequest'
			? { sessionId: 'source', threadId: 'original', turnId: 'turn', itemId: 'input', text: 'Edited', commandId: 'edit' }
			: undefined;
		const operation = f.run(id, context);
		f.select({ sessionId: 'other', threadId: 'other' });
		f.select({ sessionId: 'source', threadId: 'original' });
		await pending.complete();
		await operation;
		assert.equal(f.requests.length, 1);
		assert.deepEqual(f.opened, []);
	});
}
