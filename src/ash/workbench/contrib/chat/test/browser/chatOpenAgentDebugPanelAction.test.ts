import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { IEditorPart } from '../../../../browser/parts/editor/editorPart.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { createChatDebugResource } from '../../browser/chatDebug/chatDebugEditorInput.js';
import { registerChatDebugFileActions, registerChatOpenAgentDebugPanelAction } from '../../browser/actions/chatOpenAgentDebugPanelAction.js';
registerChatOpenAgentDebugPanelAction();
registerChatDebugFileActions();

suite('Agent Debug Logs command', () => {
	test('registers the shared file commands and opens the viewer only when needed', async () => {
		using services = new InstantiationService();
		const calls: string[] = [];
		const editors = { activePane: { id: 'other' } };
		const viewer = {
			id: 'workbench.editor.chatDebug',
			importAgentDebugLog: () => calls.push('import'),
			exportAgentDebugLog: async () => { calls.push('export'); },
		};
		services.registerInstance(IEditorPart, editors as unknown as IEditorPart);
		services.registerInstance(ICommandService, {
			executeCommand: async (id: string) => { calls.push(id); editors.activePane = viewer; },
		} as unknown as ICommandService);
		const importLog = CommandsRegistry.getCommand('workbench.action.chat.importAgentDebugLog')!;
		const exportLog = CommandsRegistry.getCommand('workbench.action.chat.exportAgentDebugLog')!;
		await services.invokeFunction(exportLog);
		await services.invokeFunction(importLog);
		await services.invokeFunction(importLog);
		await services.invokeFunction(exportLog);
		assert.deepEqual(calls, ['workbench.action.chat.openAgentDebugPanel', 'import', 'import', 'export']);
		assert.equal(CommandsRegistry.hasCommand('ash.agentTrace.resume'), false);
		assert.equal(CommandsRegistry.hasCommand('ash.chatDebug.resume'), false);
	});

	for (const target of [undefined, 'session', { sessionId: 'session', threadId: 'child', turnId: 'turn', eventId: 'event' }]) {
		test(`opens the saved location through the registered command ${JSON.stringify(target)}`, async () => {
			using services = new InstantiationService();
			const opened: IResourceEditorInput[] = [];
			services.registerInstance(IEditorService, { openEditor: async (input: IResourceEditorInput) => { opened.push(input); } } as unknown as IEditorService);
			await services.invokeFunction(CommandsRegistry.getCommand(target ? 'workbench.action.chat.openAgentDebugPanelForSession' : 'workbench.action.chat.openAgentDebugPanel')!, target);
			assert.deepEqual(opened.map(input => ({ resource: input.resource.toString(), readOnly: input.readOnly })), [
				{ resource: createChatDebugResource(target).toString(), readOnly: true },
			]);
		});
	}
});


suite('Workbench Agent Debug Logs navigation', () => {
	test('the session command applies its public filter argument and opens Logs', async () => {
		using services = new InstantiationService();
		const opened: IResourceEditorInput[] = [];
		services.registerInstance(IEditorService, { openEditor: async (input: IResourceEditorInput) => { opened.push(input); } } as unknown as IEditorService);
		await services.invokeFunction(CommandsRegistry.getCommand('workbench.action.chat.openAgentDebugPanelForSession')!, 'session', 'toolCall');
		assert.equal(opened[0]!.resource.toString(), createChatDebugResource({ sessionId: 'session', viewHint: 'logs', filter: 'toolCall' }).toString());
	});

});


test('Show Agent Debug Logs uses the current conversation through the shared navigation owner', async () => {
	using services = new InstantiationService();
	const opened: IResourceEditorInput[] = [];
	services.registerInstance(IEditorService, { openEditor: async (input: IResourceEditorInput) => { opened.push(input); } } as unknown as IEditorService);
	services.registerInstance(IChatSessionNavigationService, { getActiveConversation: () => ({ sessionId: 'session', threadId: 'child' }) } as IChatSessionNavigationService);
	await services.invokeFunction(CommandsRegistry.getCommand('workbench.action.chat.openAgentDebugPanelForSession')!);
	assert.deepEqual(opened.map(input => input.resource.toString()), ['ash-agent-trace:/session?threadId=child']);
});
