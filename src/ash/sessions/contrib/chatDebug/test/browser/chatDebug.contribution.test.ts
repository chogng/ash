import { testSessionPanes } from '../../../../test/browser/testSessionPanes.js';
import { constObservable } from '../../../../../base/common/observable.js';
import '../../../../../editor/test/browser/testEditorDom.js';
import { IContextKeyService, ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { IAgentSessionService } from '../../../../../platform/agentHost/common/agentService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../../../workbench/services/sessions/common/agentWindowService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../../../workbench/services/sessions/common/chatWorkspace.js';
import { AgentWindowModeContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { SessionsViewRegistry } from '../../../../common/views.js';
import { MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import '../../browser/chatDebug.contribution.js';

function registerHosts(services: InstantiationService, opened: IAgentWindowEntry[]): void {
	services.registerInstance(IContextKeyService, new ContextKeyService());
	services.registerInstance(IAgentWindowService, { openEntry: async (entry: IAgentWindowEntry) => { opened.push(entry); } } as unknown as IAgentWindowService);
}

suite('Sessions Agent Debug Logs entry', () => {
	for (const turnId of ['child-turn', undefined]) {
		test(`opens the active child Thread at its recorded Turn ${String(turnId)}`, async () => {
			using services = new InstantiationService();
			const opened: IAgentWindowEntry[] = [];
			registerHosts(services, opened);
			services.registerInstance(ISessionsService, { ...testSessionPanes({ grid: () => ({ activeSelection: { kind: 'session', active: { threadId: 'child', session: { sessionId: 'session', agentTree: constObservable([{ threadId: 'root', currentTurnId: 'root-turn', children: [{ threadId: 'child', currentTurnId: turnId, children: [] }] }]) } } } }) }) } as unknown as ISessionsService);
			await services.invokeFunction(CommandsRegistry.getCommand('workbench.action.chat.openAgentDebugPanelForSession')!);
			const resource = 'ash-agent-trace:/session?threadId=child' + (turnId ? '&turnId=child-turn' : '');
			assert.deepEqual(opened.map(entry => ({ id: entry.id, content: entry.content, resource: entry.editorInput?.resource.toString() })), [{ id: 'trace', content: 'editor', resource }]);
			assert.equal(SessionsViewRegistry.getViewContainer('sessions.navigation.trace'), undefined);
		});
	}

	test('current logs follow Chat and Code separately, including drafts and explicit targets', async () => {
		using services = new InstantiationService();
		using chatHost = CommandsRegistry.register(SHOW_ASH_CHAT_COMMAND, () => { });
		const opened: IAgentWindowEntry[] = [];
		registerHosts(services, opened);
		const mode = AgentWindowModeContext.bindTo(services.get(IContextKeyService));
		const selected = (id: string) => ({ kind: 'session', active: { session: { sessionId: id, agentTree: constObservable([]) }, threadId: id + '-thread' } });
		let draft = false;
		services.registerInstance(ISessionsService, {
			...testSessionPanes({ grid: () => ({ activeSelection: selected('code') }), compact: () => draft ? { kind: 'untitled' } : selected('chat') }),
			chatSelection: constObservable(undefined),
		} as unknown as ISessionsService);
		const open = CommandsRegistry.getCommand('workbench.action.chat.openAgentDebugPanelForSession')!;
		mode.set('code');
		await services.invokeFunction(open);
		mode.set('chat');
		await services.invokeFunction(open);
		draft = true;
		await services.invokeFunction(open);
		await services.invokeFunction(open, { sessionId: 'explicit' });
		assert.deepEqual(opened.map(entry => entry.editorInput?.resource.toString()), [
			'ash-agent-trace:/code?threadId=code-thread', 'ash-agent-trace:/chat?threadId=chat-thread',
			'ash-agent-trace:/import', 'ash-agent-trace:/explicit',
		]);
		assert.ok(opened.every(entry => entry.agentWindowMode === 'current'));
	});

	test('resolves the latest Turn without a subscription and ignores a late read after navigation', async () => {
		using services = new InstantiationService();
		const opened: IAgentWindowEntry[] = [];
		registerHosts(services, opened);
		let threadId = 'root';
		services.registerInstance(ISessionsService, {
			...testSessionPanes({ grid: () => ({ activeSelection: { kind: 'session', active: { session: { sessionId: 'saved', agentTree: constObservable(undefined) }, threadId } } }) }),
		} as unknown as ISessionsService);
		services.registerInstance(IAgentSessionService, {
			read: async () => ({ agentTree: { roots: [{ threadId: 'root', currentTurnId: 'last' }] } }),
		} as unknown as IAgentSessionService);
		const open = CommandsRegistry.getCommand('workbench.action.chat.openAgentDebugPanelForSession')!;
		await services.invokeFunction(open);
		const pending = services.invokeFunction(open);
		threadId = 'another';
		await pending;
		assert.deepEqual(opened.map(entry => entry.editorInput?.resource.toString()), ['ash-agent-trace:/saved?threadId=root&turnId=last']);
	});

	test('keeps the offline import entry when there is no active Session', async () => {
		using services = new InstantiationService();
		const opened: IAgentWindowEntry[] = [];
		registerHosts(services, opened);
		services.registerInstance(ISessionsService, { ...testSessionPanes({ grid: () => ({ activeSelection: undefined }) }) } as unknown as ISessionsService);
		await services.invokeFunction(CommandsRegistry.getCommand('workbench.action.chat.openAgentDebugPanelForSession')!);
		assert.equal(opened[0].editorInput?.resource.toString(), 'ash-agent-trace:/import');
	});
});

suite('Sessions Agent Debug Logs commands', () => {
	test('retires previous command IDs without registering aliases', () => {
		for (const id of ['sessions.open.trace', 'sessions.trace.open', 'sessions.trace.import', 'sessions.trace.showOutput', 'ash.agentTrace.resume', 'ash.chatDebug.resume', 'sessions.chatDebug.showOutput']) {
			assert.equal(CommandsRegistry.hasCommand(id), false, id);
		}
	});

	test('opens a resource or menu context with a filter independently of the active session', async () => {
		using services = new InstantiationService();
		const opened: IAgentWindowEntry[] = [];
		registerHosts(services, opened);
		const sessionResource = URI.parse('ash-agent-trace:/saved?threadId=thread');
		for (const target of [sessionResource, { sessionResource }]) {
			await services.invokeFunction(CommandsRegistry.getCommand('workbench.action.chat.openAgentDebugPanelForSession')!, target, 'toolCall');
			assert.equal(opened.at(-1)?.editorInput?.resource.toString(), 'ash-agent-trace:/saved?threadId=thread&viewHint=logs&filter=toolCall');
		}
	});

	test('keeps Agent Debug Logs out of the Activity Bar', () => {
		assert.equal(MenuRegistry.getMenuItems(Menus.ActivityBar).some(item => 'command' in item && item.command.id === 'workbench.action.chat.openAgentDebugPanel'), false);
	});
	for (const source of [undefined, 'restore']) {
		test(`opens the home view without a session when source is ${String(source)}`, async () => {
			using services = new InstantiationService();
			const opened: IAgentWindowEntry[] = [];
			registerHosts(services, opened);
			await services.invokeFunction(CommandsRegistry.getCommand('workbench.action.chat.openAgentDebugPanel')!, source);
			assert.equal(opened[0].editorInput?.resource.toString(), 'ash-agent-trace:/import');
			assert.equal(opened[0].restoreCommand, 'workbench.action.chat.openAgentDebugPanel');
		});
	}
});
