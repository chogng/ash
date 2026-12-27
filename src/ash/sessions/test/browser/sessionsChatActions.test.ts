import '../../../editor/test/browser/testEditorDom.js';
import '../../browser/actions/sessionsChatActions.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter } from '../../../base/common/event.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { resetNlsResolver } from '../../../nls.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { IAgentThreadService } from '../../../platform/agentHost/common/agentService.js';
import { CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../platform/dialogs/common/dialogs.js';
import { IQuickInputService, type IQuickPick, type IQuickPickDidAcceptEvent, type IQuickInputHideEvent } from '../../../platform/quickinput/common/quickInput.js';
import { quickInputServiceTestControls } from '../../../platform/quickinput/test/browser/testQuickInputService.js';
import { registerChatExecuteActions } from '../../../workbench/contrib/chat/browser/actions/chatExecuteActions.js';
import { ForkConversationActionId } from '../../../workbench/contrib/chat/browser/actions/chatForkActions.js';
import { ISessionProviderScopeService } from '../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { copySession, createSession } from '../../../workbench/contrib/sessions/common/sessionModel.js';
import { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { testSessionLookup } from '../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { IChatService } from '../../../workbench/services/chat/common/chatService.js';
import { IChatSessionNavigationService } from '../../../workbench/services/chat/common/chatSessionNavigationService.js';
import type { IChatWidgetModel } from '../../../workbench/contrib/chat/browser/widget/chatWidget.js';
import { initializeTestLocalization } from '../../../workbench/services/localization/test/common/localizationTestUtils.js';

registerChatExecuteActions();

function sessionForkFixture(services: InstantiationService) {
	const original = createSession({
		sessionId: 'source', title: 'Source', status: 'active', nextApprovalMode: 'manual',
		chats: [{ threadId: 'child', origin: { type: 'fork', parentThreadId: 'source', parentSequence: 1 }, status: 'active' }],
	});
	const session = copySession(original, { capabilities: { ...original.capabilities.get(), supportsFork: true } });
	const opened: string[][] = [];
	const forks: Parameters<IAgentThreadService['fork']>[0][] = [];
	const directories: unknown[] = [];
	const state = { revision: 0, repositories: [{ rootPath: '/repo' }] };
	services.registerInstance(ISessionsManagementService, { ...testSessionLookup, sessions: [session] } as unknown as ISessionsManagementService);
	services.registerInstance(IAccessibilityService, { status() { } } as unknown as IAccessibilityService);
	services.registerInstance(IChatSessionNavigationService, {
		get revision() { return state.revision; },
		getActiveConversation: () => ({ sessionId: 'other', threadId: 'other' }),
		openConversation: async (sessionId, threadId) => { opened.push([sessionId, threadId]); },
	} as IChatSessionNavigationService);
	services.registerInstance(IChatService, {
		readThread: async () => ({ thread: { title: 'Child' }, directory: { type: 'local', root: '/repo/subfolder' } }),
	} as unknown as IChatService);
	services.registerInstance(ISessionProviderScopeService, {
		getScope: () => ({
			assertCurrent() { }, backendIdentity: () => 'backend-source',
			services: { host: { localGit: { readRepositoryContexts: async (value: unknown) => { directories.push(value); return state.repositories; } } } },
		}),
	} as unknown as ISessionProviderScopeService);
	services.registerInstance(IAgentThreadService, {
		fork: async options => {
			forks.push(options);
			return { sessionId: options.target === 'thread' ? options.sessionId : 'independent', threadId: 'fork' };
		},
	} as IAgentThreadService);
	const run = (destination: 'chat' | 'worktree') => services.invokeFunction(CommandsRegistry.getCommand(ForkConversationActionId)!, {
		sessionId: 'source', threadId: 'child', destination,
	}) as Promise<void>;
	return { state, run, opened, forks, directories };
}

test('Fork from a background row opens the requested branch and coalesces only matching destinations', async () => {
	using services = new InstantiationService();
	const { run, forks, opened, directories } = sessionForkFixture(services);
	await Promise.all([run('chat'), run('worktree'), run('worktree')]);
	assert.deepEqual(forks.map(({ sessionId, threadId, target }) => [sessionId, threadId, target]), [
		['source', 'child', 'thread'], ['source', 'child', 'session'],
	]);
	assert.deepEqual(directories, [{ sessionId: 'backend-source', path: '/repo/subfolder' }]);
	assert.deepEqual(opened, [['source', 'fork'], ['independent', 'fork']]);
});

test('Fork in a new worktree rejects unrelated repositories without creating a plain session', async () => {
	using services = new InstantiationService();
	const { state, run, forks, opened } = sessionForkFixture(services);
	state.repositories = [{ rootPath: '/repo/subfolder/other' }];
	await assert.rejects(run('worktree'), /Git repository/);
	assert.deepEqual(forks, []);
	assert.deepEqual(opened, []);
});

test('Fork from a background row does not steal focus after navigation', async () => {
	using services = new InstantiationService();
	const { state, run, forks, opened } = sessionForkFixture(services);
	const operation = run('chat');
	state.revision++;
	await operation;
	assert.equal(forks.length, 1);
	assert.deepEqual(opened, []);
});

for (const retired of [false, true]) test(`Permission selection stays with its originating composer (retired ${retired})`, async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const accepted = lifetime.add(new Emitter<IQuickPickDidAcceptEvent>());
	const hidden = lifetime.add(new Emitter<IQuickInputHideEvent>());
	const calls: string[] = [];
	const model = { composerGeneration: 1, inputState: {}, selectApprovalMode: (mode: string) => calls.push(mode) } as unknown as IChatWidgetModel;
	const picker = { selectedItems: [{ id: 'manual' }], onDidAccept: accepted.event, onDidHide: hidden.event, show() { }, hide() { hidden.fire({ reason: 3 }); }, dispose() { }, [Symbol.dispose]() { } } as unknown as IQuickPick<{ label: string; id: string; }>;
	services.registerInstance(IQuickInputService, { ...quickInputServiceTestControls, createQuickPick: () => picker, input: async () => undefined } as IQuickInputService);
	services.registerInstance(IDialogService, { confirm: async () => assert.fail('Manual mode does not prompt for confirmation') } as unknown as IDialogService);
	services.registerInstance(ICommandService, { executeCommand: async (id: string, value: unknown) => services.invokeFunction(CommandsRegistry.getCommand(id)!, value) } as unknown as ICommandService);
	const operation = services.invokeFunction(CommandsRegistry.getCommand('chat.permission')!, model) as Promise<void>;
	if (retired) Object.assign(model, { composerGeneration: 2 });
	accepted.fire({ inBackground: false });
	await operation;
	assert.deepEqual(calls, retired ? [] : ['manual']);
});

for (const change of ['switch', 'disable', 'cancel', 'none'] as const) test(`The permission slash command applies only to its confirmed, current composer (${change})`, async () => {
	using localization = toDisposable(resetNlsResolver);
	initializeTestLocalization('zh-CN');
	using services = new InstantiationService();
	const confirmation = new DeferredPromise<{ confirmed: boolean; }>();
	let warning: string | undefined;
	services.registerInstance(IDialogService, {
		confirm: (options: { message: string; }) => { warning = options.message; return confirmation.p; },
	} as unknown as IDialogService);
	services.registerInstance(ICommandService, { executeCommand: async (id: string, value: unknown) => services.invokeFunction(CommandsRegistry.getCommand(id)!, value) } as unknown as ICommandService);
	const calls: string[] = [];
	const state = { aiDisabled: false };
	const model = { composerGeneration: 1, inputState: state, selectApprovalMode: (mode: string) => calls.push(mode) } as unknown as IChatWidgetModel;
	const operation = services.invokeFunction(CommandsRegistry.getCommand('chat.permission')!, model, 'bypassPermissions') as Promise<void>;
	if (change === 'switch') Object.assign(model, { composerGeneration: 2 });
	if (change === 'disable') state.aiDisabled = true;
	await confirmation.complete({ confirmed: change !== 'cancel' });
	await operation;
	assert.equal(warning, '跳过大部分权限审批？');
	assert.deepEqual(calls, change === 'none' ? ['bypassPermissions'] : []);
});
