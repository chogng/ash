import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ISessionsService, type StoredChatSelection } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { CHAT_WORKSPACE_ENTRY_REQUEST, SHOW_ASH_CHAT_COMMAND, SHOW_CHAT_WORKSPACE_COMMAND } from '../../../../../workbench/services/sessions/common/chatWorkspace.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../../../workbench/services/sessions/common/agentWindowService.js';
import { IChatViewFactory } from '../../../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import { IWorkflowCatalog } from '../../../workflows/browser/workflowCatalog.js';
import { ChatWorkspaceContribution, registerChatWorkspace } from '../../electron-browser/chatWorkspace.contribution.js';

const contributionIds = registerChatWorkspace();
ensureNoDisposablesAreLeakedInTestSuite();

test('Ash Chat creates and restores its entry without a conversation adapter', async () => {
	assert.deepEqual(contributionIds, [ChatWorkspaceContribution.ID]);
	const selection = observableValue<StoredChatSelection | undefined>('selection', undefined);
	const entries: { entry: IAgentWindowEntry; source?: string; }[] = [];
	const stored = new Map<string, string>();
	let nextDraft = 0;
	using services = new InstantiationService(new ServiceCollection(
		[IAgentWindowService, { _serviceBrand: undefined, openEntry: async (entry, _arg, options) => { entries.push({ entry, source: options?.source }); } } as IAgentWindowService],
		[IStorageService, { get: (key: string) => stored.get(key), store(key: string, value: string) { stored.set(key, value); } } as unknown as IStorageService],
		[ISessionsService, {
			chatSelection: selection,
			openChatDraft: () => selection.set({ kind: 'draft', id: `draft-${++nextDraft}` }, undefined),
			restoreChatSelection: async () => { assert.ok(selection.get()); },
		} as unknown as ISessionsService],
		[ISessionsManagementService, { getSessionReplacement: () => undefined, getReplacedDraft: () => undefined } as unknown as ISessionsManagementService],
		[IOpenerService, { registerOpener: () => Disposable.None } as unknown as IOpenerService],
		[IWorkflowCatalog, {
			_serviceBrand: undefined,
			records: constObservable([]), activity: constObservable(undefined),
			watch: () => assert.fail('Unexpected workflow subscription'), write: async () => assert.fail('Unexpected workflow write'),
		} satisfies IWorkflowCatalog],
		[IChatViewFactory, { registerSource: () => Disposable.None } as unknown as IChatViewFactory],
	));
	const commands = { _serviceBrand: undefined, executeCommand: (id: string, ...args: unknown[]) => services.invokeFunction(CommandsRegistry.getCommand(id)!, ...args) } as ICommandService;
	services.registerInstance(ICommandService, commands);
	using contribution = services.createInstance(ChatWorkspaceContribution, constObservable([]));

	await commands.executeCommand('sessions.open.new', 'startup');
	assert.equal(entries[0]?.entry.restoreCommand, SHOW_ASH_CHAT_COMMAND);
	assert.equal(entries[0]?.source, 'startup');
	assert.deepEqual(selection.get(), { kind: 'draft', id: 'draft-1' });
	await commands.executeCommand(entries[0]!.entry.newSessionCommand!);
	assert.deepEqual(selection.get(), { kind: 'draft', id: 'draft-2' });

	assert.equal(await commands.executeCommand(SHOW_CHAT_WORKSPACE_COMMAND, CHAT_WORKSPACE_ENTRY_REQUEST), entries[0]?.entry);
	await commands.executeCommand(SHOW_CHAT_WORKSPACE_COMMAND, 'restore');
	assert.equal(entries[2]?.source, 'restore');
	assert.deepEqual(selection.get(), { kind: 'draft', id: 'draft-2' });

	selection.set({ kind: 'draft', id: 'task-chat' }, undefined);
	await commands.executeCommand(SHOW_ASH_CHAT_COMMAND);
	assert.equal(entries[3]?.entry.chatSource, 'ashChat');
	assert.deepEqual(selection.get(), { kind: 'draft', id: 'task-chat' });
});
