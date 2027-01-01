import { testSessionLookup } from '../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { submitTestTurn } from './testSessionRequests.js';
import { chatTurnChanges, createSession, copySession } from '../../../workbench/contrib/sessions/common/sessionModel.js';
import type { ICommandService } from '../../../platform/commands/common/commands.js';
import { languagePackCatalog as chineseCatalog } from '../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { ChatAIDisabledSettingId, preferredNameInput } from '../../../platform/chat/common/chatSettings.js';
import { ProfileConfiguration } from '../../../workbench/contrib/sessions/common/profile.js';
import { ChatRequestQueueKind, ChatThreadNotFoundError } from '../../../workbench/services/chat/common/chatService.js';
import { observableFromEvent, observableValue } from '../../../base/common/observable.js';
import { TestConfigurationService } from '../../../workbench/services/configuration/test/common/testServices.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IsPhoneLayoutContext, IsSessionsWindowContext } from '../../../workbench/common/contextkeys.js';
import type { IStorageService } from '../../../platform/storage/common/storage.js';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { test } from 'mocha';
import { DeferredPromise } from '../../../base/common/async.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { canceled, isCancellationError } from '../../../base/common/errors.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { ChatWidgetModel, type ChatWidgetSelection } from '../../../workbench/contrib/sessions/browser/chat/chatWidgetModel.js';
import { AshChatModel } from '../../contrib/chat/browser/ashChatModel.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { IDocumentControlService, type DocumentControlService } from '../../contrib/documentControl/browser/documentControlService.js';
import { codeConversationWorkspaceKey } from '../../../workbench/contrib/sessions/common/codeConversationDefaults.js';
import { SessionsChatService } from '../../../workbench/contrib/sessions/providers/agentHost/browser/sessionsChatService.js';
import type { ISessionProviderScope, ISessionProviderScopeService } from '../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { ChatService } from '../../../workbench/services/chat/browser/chatService.js';
import { createDisconnectedAgentSessionService, createDisconnectedAgentThreadService } from '../../../platform/agentHost/browser/appServerAgentService.js';
import type { IAgentTurnService } from '../../../platform/agentHost/common/agentService.js';
import type { AgentContextUsage, AgentInteractionOffer, QueuedMessage, ThreadRead, ThreadSnapshotHistory, ThreadSubscription, ThreadUpdateEnvelope, ThreadTranscriptUpdateEnvelope, SessionOperationInput, ThreadItem, Turn } from '../../../platform/agentHost/common/agent.js';
import type { AdvisorConfig, IAgentModelsService, ModelCatalogEntry } from '../../../platform/models/common/agentModels.js';
import type { IAgentExecutionSettingsService } from '../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { IAppServerApi, type AppServerConnectionState, type IAppServerConnectionRecovery } from '../../../platform/agentHost/common/appServerApi.js';
import type { ITurnChangesApi, TurnChangeDetails, TurnChangeSetSummary, TurnChangesUpdate } from '../../../platform/agentHost/common/agentTurnChanges.js';
import type { IAgentSkill, IPromptsService } from '../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import type { ILanguageModelsService } from '../../../workbench/contrib/chat/common/languageModels.js';
import type { INativeChatModelPreferencesService } from '../../contrib/chat/browser/nativeChatModelPreferencesService.js';
import type { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { type ISession, type ISessionComposerState, getChatSessionArtifacts, chatCreationKinds, isChatCreationKind, type ChatCreationKind } from '../../../workbench/services/sessions/common/session.js';
import { captureChatDraft, resolveChatContextAttachment, type ChatContextAttachment } from '../../../workbench/services/chat/common/chatContextService.js';
import { resetNlsResolver, setNlsMessages } from '../../../nls.js';
import { URI } from '../../../base/common/uri.js';
import { EXTERNAL_DOCUMENT_SCHEME, getActiveArtifactBinding, saveArtifactSessionBinding } from '../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { SessionArtifactType, type ISessionArtifact } from '../../../platform/agentHost/common/sessionArtifacts.js';
import { readPendingCreationKind, writePendingCreationKind } from '../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { getChatCreationContext } from '../../../workbench/contrib/sessions/common/chatCreation.js';
import { BotAgentRole, type RoleBot } from '../../../workbench/contrib/sessions/common/agentBot.js';
import { ChatActivityTitles } from '../../../workbench/contrib/sessions/browser/chat/chatActivityTitles.js';
import { persistentProgress } from '../../../workbench/contrib/chat/common/model/chatPersistent.js';
import { chatTranscriptListItems, chatWorkingProgress, readStreamingTopLevelStringField, type ChatArtifactActivity } from '../../../workbench/contrib/chat/common/model/chatViewModel.js';

ensureNoDisposablesAreLeakedInTestSuite();

function snapshot(threadId: string, sequence = 1, waiting = false): ThreadRead {
	const usage = { modelInvocations: 0, inputTokens: { reported: 0, complete: true }, outputTokens: { reported: 0, complete: true }, cachedInputTokens: { reported: 0, complete: true }, cacheWriteInputTokens: { reported: 0, complete: true }, reasoningTokens: { reported: 0, complete: true } };
	return { thread: { advisor: { type: 'default' }, agentId: 'agent', origin: { type: 'root' }, sessionId: 'session', threadId, title: `Sequence ${sequence}`, status: 'active', sequence, usage, turns: waiting ? [{ turnId: `turn-${threadId}`, status: 'waitingForApproval', execution: 'agent', kind: 'coding', approvalMode: 'manual', usage, items: [] }] : [] }, transcript: { sessionId: 'session', threadId, durableSequence: sequence, revision: sequence, entries: [] } };
}

test('Persistent progress uses committed wait evidence and restores the original deadline', () => {
	const base = snapshot('A', 1, true).thread.turns[0];
	const { turnId } = base;
	const call = (name: string, args: unknown) => ({
		type: 'toolCall' as const, itemId: name, turnId, toolCallId: name, name, argumentsJson: JSON.stringify(args),
		binding: { registryGeneration: 1, definitionDigest: 'fixture', sourceChain: [{ type: 'extension' as const, id: name }], caller: { type: 'direct' as const } },
	});
	const result = (toolCallId: string, isError = false) => ({
		type: 'toolResult' as const, itemId: `result-${toolCallId}`, turnId, toolCallId, isError, text: 'result',
	});
	const status = call('update_up_next', { status: 'Check the quota.', result_ready: true, history_summary: 'Done. Monitoring.' });
	const sleep = call('sleep', { duration_ms: 120000 });
	const items = [status, result(status.name), sleep];
	const turn = { ...base, status: 'running' as const, reasoningEffort: 'persistent' as const, startedToolCallIds: [sleep.name], items };
	const entries = items.map(item => ({ type: 'item' as const, entryId: item.itemId, turnId, item, transient: false, timestamp: 5000 }));
	const progress = persistentProgress(turn, entries);
	assert.deepEqual(progress, { kind: 'sleeping', wakeAt: 125000, status: 'Check the quota.', summary: 'Done. Monitoring.' });
	assert.deepEqual(chatTranscriptListItems(entries, turnId, [turn]), []);
	assert.equal(persistentProgress({ ...turn, status: 'interrupted' }, entries), undefined);
	const ordinary = { ...turn, reasoningEffort: 'high' as const };
	assert.equal(persistentProgress(ordinary, entries), undefined);
	assert.equal(chatTranscriptListItems(entries, turnId, [ordinary]).length, 2);
	assert.deepEqual(persistentProgress({ ...turn, startedToolCallIds: [] }, entries), { kind: 'working' });
	assert.deepEqual(persistentProgress({ ...turn, items: [{ ...sleep, binding: undefined }] }, entries), { kind: 'working' });
	assert.deepEqual(persistentProgress({ ...turn, items: [...items, result(sleep.name)] }, entries), { kind: 'working' });
	const failure = result(sleep.name, true);
	const failed = [...entries, { ...entries[0], entryId: failure.itemId, item: failure }];
	assert.equal(chatTranscriptListItems(failed, turnId, [turn])[0]?.isError, true);
	const rejected = persistentProgress({ ...turn, items: [status, result(status.name, true), sleep] }, []);
	assert.deepEqual(rejected, { kind: 'sleeping', wakeAt: undefined, status: undefined, summary: undefined });
});

test('working progress keeps the submitted clock, restores request time and isolates turns', () => {
	const turn = { ...snapshot('A', 1, true).thread.turns[0], status: 'running' as const };
	const request = {
		id: 'request', text: 'hello', transient: false, type: 'userMessage' as const, timestamp: 1300,
		requestSource: { sessionId: 'session', threadId: 'A', turnId: turn.turnId, itemId: 'request' },
	};
	const draft = chatWorkingProgress(undefined, 1, undefined, [], 1000);
	const accepted = chatWorkingProgress(draft, 1, turn, [request], 2000);
	assert.equal(accepted.startedAt, 1000);
	assert.equal(chatWorkingProgress(accepted, 1, turn, [request], 2500), accepted);
	assert.equal(chatWorkingProgress(accepted, 2, turn, [request], 3000).startedAt, 1300);
	assert.equal(chatWorkingProgress(accepted, 1, { ...turn, turnId: 'new' }, [request], 4000).startedAt, 4000);
});

test('working progress follows started calls and ignores old, partial, queued and completed calls', () => {
	const turn = { ...snapshot('A', 1, true).thread.turns[0], status: 'running' as const, startedToolCallIds: ['read'] };
	const { turnId } = turn;
	const call = {
		type: 'toolCall' as const, itemId: 'read', toolCallId: 'read', turnId, name: 'tool', argumentsJson: '{}',
		binding: { registryGeneration: 1, definitionDigest: 'fixture', sourceChain: [], caller: { type: 'direct' as const }, activity: { type: 'fileRead' as const, path: 'a.ts', offset: 0, limit: 100 } },
	};
	const entry = { type: 'item' as const, entryId: 'entry', item: call, turnId, transient: false };
	const items = chatTranscriptListItems([entry], turnId, [turn]);
	const progress = chatWorkingProgress(undefined, 1, turn, items, 1000);
	assert.equal(progress.activity, 'reading');
	assert.equal(chatWorkingProgress(progress, 1, { ...turn, turnId: 'B' }, items, 1100).activity, 'working');
	const partial = chatTranscriptListItems([{ ...entry, transient: true }], turnId, [turn]);
	const queued = chatTranscriptListItems([entry], turnId, [{ ...turn, startedToolCallIds: [] }]);
	const finished = chatTranscriptListItems([entry, {
		...entry, entryId: 'result', item: { type: 'toolResult' as const, itemId: 'result', turnId, toolCallId: 'read', text: 'done', isError: false },
	}], turnId, [turn]);
	for (const list of [partial, queued, finished]) {
		assert.equal(chatWorkingProgress(progress, 1, turn, list, 1200).activity, 'working');
	}
});

test('streaming top-level JSON field scanner ignores nested objects and handles partial payloads', () => {
	assert.equal(readStreamingTopLevelStringField('{"kind":"docs","title":"Plan', 'kind'), 'docs');
	assert.equal(readStreamingTopLevelStringField('{"title":"A \\"quoted\\" doc","kind":"slides","content":{"type":"canvas"', 'kind'), 'slides');
	assert.equal(readStreamingTopLevelStringField('{"content":{"type":"document","text":"{\\"kind\\":\\"sheet\\"}"},"kind":"docs"}', 'kind'), 'docs');
	assert.equal(readStreamingTopLevelStringField('{"content":{"type":"canvas","edits":[{"shape":{"kind":"frame"}}]}}', 'kind'), undefined);
	assert.equal(readStreamingTopLevelStringField('{"kind":"mo', 'kind'), undefined);
});

test('working progress tracks native Artifact creation and edits while keeping reads on reading', () => {
	const turn = { ...snapshot('A', 1, true).thread.turns[0], status: 'running' as const, startedToolCallIds: ['art'] };
	const { turnId } = turn;
	const productBinding = {
		registryGeneration: 1, definitionDigest: 'fixture',
		sourceChain: [{ type: 'product' as const, component: 'ash-app-tools' }],
		caller: { type: 'direct' as const },
	};
	const callItems = (name: string, argumentsJson: string, options: { transient?: boolean; started?: boolean; sourceChain?: typeof productBinding.sourceChain; } = {}) => {
		const call = {
			type: 'toolCall' as const, itemId: 'art', toolCallId: 'art', turnId, name, argumentsJson,
			binding: { ...productBinding, sourceChain: options.sourceChain ?? productBinding.sourceChain },
		};
		const activeTurn = { ...turn, startedToolCallIds: options.started === false ? [] : ['art'] };
		return {
			turn: activeTurn,
			items: chatTranscriptListItems([{ type: 'item' as const, entryId: 'entry', item: call, turnId, transient: options.transient ?? false }], turnId, [activeTurn]),
		};
	};

	for (const kind of ['docs', 'sheet', 'data', 'slides', 'design', 'whiteboard', 'motion'] as const) {
		const streaming = callItems('create_artifact', `{"title":"Draft","kind":"${kind}","content":{"type":"doc`, { transient: true, started: false });
		assert.equal(chatWorkingProgress(undefined, 1, streaming.turn, streaming.items, 1000).activity, kind);
	}
	const incomplete = callItems('create_artifact', '{"title":"Draft","ki', { transient: true, started: false });
	assert.equal(chatWorkingProgress(undefined, 1, incomplete.turn, incomplete.items, 1000).activity, 'working');

	const nonProduct = callItems('create_artifact', '{"kind":"docs"}', { transient: true, started: false, sourceChain: [{ type: 'mcp' as const, serverId: 'ext', remoteName: 'create_artifact' }] as unknown as typeof productBinding.sourceChain });
	assert.equal(chatWorkingProgress(undefined, 1, nonProduct.turn, nonProduct.items, 1000).activity, 'working');

	assert.equal(chatWorkingProgress(undefined, 1, ...(() => { const x = callItems('edit_bound_document', '{"revision":"0"', { transient: true, started: false }); return [x.turn, x.items] as const; })(), 1000).activity, 'docs');
	assert.equal(chatWorkingProgress(undefined, 1, ...(() => { const x = callItems('edit_bound_sheet', '{"revision":"0"', { transient: true, started: false }); return [x.turn, x.items] as const; })(), 1000).activity, 'sheet');
	assert.equal(chatWorkingProgress(undefined, 1, ...(() => { const x = callItems('edit_bound_data', '{"revision":"0"', { transient: true, started: false }); return [x.turn, x.items] as const; })(), 1000).activity, 'data');

	for (const canvasKind of ['slides', 'design', 'whiteboard', 'motion'] as const satisfies readonly ChatArtifactActivity[]) {
		const x = callItems('edit_bound_canvas', '{"revision":"0"', { transient: true, started: false });
		assert.equal(chatWorkingProgress(undefined, 1, x.turn, x.items, 1000, canvasKind).activity, canvasKind);
	}
	const canvasFallback = callItems('edit_bound_canvas', '{"revision":"0"', { transient: true, started: false });
	assert.equal(chatWorkingProgress(undefined, 1, canvasFallback.turn, canvasFallback.items, 1000, undefined).activity, 'writing');
	assert.equal(chatWorkingProgress(undefined, 1, canvasFallback.turn, canvasFallback.items, 1000, 'docs').activity, 'writing');

	const readStarted = callItems('read_bound_artifact', '{}', { transient: false, started: true });
	assert.equal(chatWorkingProgress(undefined, 1, readStarted.turn, readStarted.items, 1000, 'slides').activity, 'reading');
	const readDataStarted = callItems('read_bound_data', '{"offset":0}', { transient: false, started: true });
	assert.equal(chatWorkingProgress(undefined, 1, readDataStarted.turn, readDataStarted.items, 1000, 'data').activity, 'reading');
	const readStreaming = callItems('read_bound_artifact', '{', { transient: true, started: false });
	assert.equal(chatWorkingProgress(undefined, 1, readStreaming.turn, readStreaming.items, 1000, 'docs').activity, 'working');

	const blocked = callItems('edit_bound_document', '{"revision":"0"', { transient: true, started: false });
	assert.equal(chatWorkingProgress(undefined, 1, { ...blocked.turn, status: 'waitingForApproval' }, blocked.items, 1000).activity, 'approval');
});

function optionalPrompt(status: 'running' | 'completed' | 'interrupted', answered = false, trusted = true, label = 'A') {
	const read = snapshot('A', 1, true);
	const turn = read.thread.turns[0];
	const { turnId } = turn;
	const request = {
		questions: [{
			id: 'ash.choice', header: '', question: 'Which?', required: true, allowFreeForm: false, options: [
				{ label, description: '', preview: { kind: 'markdown', value: '**A**' } }, { label: 'B', description: '' },
			]
		}]
	};
	const items: ThreadItem[] = [
		{
			type: 'toolCall', itemId: 'ask', toolCallId: 'a', turnId, name: 'request_user_input_async', argumentsJson: '{}',
			binding: trusted ? { registryGeneration: 1, definitionDigest: 'fixture', sourceChain: [{ type: 'product', component: 'ash-app-server' }], caller: { type: 'direct' } } : undefined
		},
		{ type: 'toolResult', itemId: 'receipt', toolCallId: 'a', turnId, text: JSON.stringify({ accepted: true, id: 'a', request }), isError: false },
	];
	if (answered) items.push({ type: 'userMessage', itemId: 'answer', turnId, clientId: 'answer-receipt', text: 'A' });
	return { ...read, thread: { ...read.thread, turns: [{ ...turn, items, status }] }, updates: [] };
}

test('optional questions steer the current turn and do not resolve a pending interaction', async () => {
	const f = fixture('Cowork', async () => optionalPrompt('running'));
	using resources = f.resources;
	f.threadApi.read = async () => optionalPrompt('running', true);
	await f.model.initialize();
	const prompt = f.model.inputState.interaction!;
	assert.equal(prompt.requestId, 'answer-receipt');
	assert.equal(f.model.interaction, undefined);
	assert.equal(f.model.inputState.interaction, prompt);
	const reply = { type: 'userInput' as const, response: { answers: { 'ash.choice': { value: 'A' } } } };
	await assert.rejects(f.model.resolveInteraction(reply, 'stale'), isCancellationError);
	await assert.rejects(f.model.resolveInteraction({ type: 'userInput', response: { answers: { 'ash.choice': { value: 'C' } } } }, prompt.requestId), isCancellationError);
	await f.model.resolveInteraction(reply, prompt.requestId);
	assert.equal(f.steers.length, 1);
	assert.equal(f.steers[0].turnId, 'turn-A');
	assert.equal(f.steers[0].commandId, prompt.requestId);
	assert.equal(f.starts.length, 0);
	assert.equal(f.model.inputState.interaction, undefined);
});

test('optional questions show the answer without exposing the tool reference as an attachment', () => {
	const turn = optionalPrompt('completed', true).thread.turns[0];
	const { turnId } = turn;
	const input: ThreadItem[] = [
		...turn.items,
		{ type: 'userContext', itemId: 'ref', turnId, name: 'question_id', content: 'a' },
		{ type: 'userContext', itemId: 'file', turnId, name: 'question_id', content: 'actual file' },
	];
	const items = chatTranscriptListItems(input.map(item => ({ type: 'item', entryId: item.itemId, item, turnId, transient: false })), turnId, [turn]);
	assert.deepEqual(items.filter(item => item.type === 'userContext').map(item => item.contextText), ['actual file']);
	assert.equal(items.find(item => item.type === 'userMessage')?.text, 'A');
});

test('optional questions give priority to owned approvals and ignore stale or untrusted results', async () => {
	for (const snapshot of [optionalPrompt('interrupted'), optionalPrompt('running', false, false), optionalPrompt('running', true)]) {
		const f = fixture('Cowork', async () => snapshot);
		using resources = f.resources;
		await f.model.initialize();
		assert.equal(f.model.inputState.interaction, undefined);
	}
	const f = fixture('Cowork', async () => optionalPrompt('running'));
	using resources = f.resources;
	await f.model.initialize();
	const displayed = f.model.inputState.interaction!.requestId;
	f.offers.fire(approval('owned'));
	assert.equal(f.model.inputState.interaction?.requestId, 'owned');
	await assert.rejects(f.model.resolveInteraction({ type: 'cancelUserInput' }, displayed), isCancellationError);
	assert.equal(f.steers.length, 0);
});

test('optional questions treat command-like labels as literal answers after completion', async () => {
	const f = fixture('Cowork', async () => optionalPrompt('completed', false, true, '/review'));
	using resources = f.resources;
	await f.model.initialize();
	const id = f.model.inputState.interaction!.requestId;
	await f.model.resolveInteraction({ type: 'userInput', response: { answers: { 'ash.choice': { value: '/review' } } } }, id);
	assert.equal(f.starts.length, 1);
	assert.equal(f.starts[0].commandInterpretation, 'literal');
	assert.equal(f.starts[0].commandId, id);
	assert.equal(f.steers.length, 0);
});

test('optional questions can be dismissed after completion without starting work', async () => {
	const f = fixture('Code', async () => optionalPrompt('completed'));
	using resources = f.resources;
	await f.model.initialize();
	await f.model.resolveInteraction({ type: 'cancelUserInput' }, f.model.inputState.interaction!.requestId);
	assert.equal(f.model.inputState.interaction, undefined);
	assert.equal(f.steers.length + f.starts.length, 0);
});

test('a user choice displays the selected label without inferring that the task completed', () => {
	const titles = new ChatActivityTitles();
	const source = snapshot('A', 1, true).thread;
	const turn = { ...source.turns[0], status: 'running' as const };
	const { turnId } = turn;
	const input: ThreadItem[] = [
		{
			type: 'toolCall', itemId: 'ask', toolCallId: 'a', turnId, name: 'request_user_input', argumentsJson: '{}',
			binding: { registryGeneration: 1, definitionDigest: 'fixture', sourceChain: [{ type: 'product', component: 'ash-app-server' }], caller: { type: 'direct' } },
		},
		{ type: 'toolResult', itemId: 'result', toolCallId: 'a', turnId, text: '{"answer":"摘要"}', isError: false },
	];
	const items = chatTranscriptListItems(input.map(item => ({ type: 'item', entryId: item.itemId, item, turnId, transient: false })), turnId, [turn]);
	let requests = 0;
	const rendered = titles.present(items, { ...source, turns: [turn] }, {
		generateActivityTitle: async () => { requests++; return { active: 'Changing', completed: 'Applied' }; },
	}, () => { });
	assert.equal(requests, 0);
	assert.equal(rendered[0].text, 'Selected 摘要');
	const freeText = input.map(item => item.type === 'toolCall' ? { ...item, argumentsJson: '{"options":[]}' } : item);
	const textItems = chatTranscriptListItems(freeText.map(item => ({ type: 'item', entryId: item.itemId, item, turnId, transient: false })), turnId, [turn]);
	assert.equal(titles.present(textItems, { ...source, turns: [turn] }, undefined, () => { })[0].text, 'Question answered');
});

test('activity titles follow the active group, deduplicate renders and never infer from history', async () => {
	const titles = new ChatActivityTitles();
	const source = snapshot('A', 1, true).thread;
	const turn = { ...source.turns[0], status: 'running' as const };
	const thread = { ...source, turns: [turn] };
	const { turnId } = turn;
	const history = { ...thread, turns: [{ ...turn, status: 'completed' as const }] };
	const input: ThreadItem[] = [
		{ type: 'reasoning', itemId: 'r1', turnId, state: [], text: '**Checking files**\nDetails' },
		{ type: 'toolCall', itemId: 'read', toolCallId: 'a', turnId, name: 'read_file', argumentsJson: '{}' },
		{ type: 'toolResult', itemId: 'result', toolCallId: 'a', turnId, text: 'ok', isError: false },
	];
	const labels = new DeferredPromise<{ active: string; completed: string; }>();
	const requests: string[][] = [];
	let changes = 0;
	const render = (current: ThreadRead['thread']) => titles.present(chatTranscriptListItems(
		input.map(item => ({ type: 'item', entryId: item.itemId, item, turnId, transient: false })), turnId, current.turns,
		{ sessionId: 'session', threadId: 'A', groupResponsesByTurn: true },
	), current, {
		generateActivityTitle: async (_session, _thread, _turn, ids) => {
			requests.push([...ids]);
			return labels.p;
		},
	}, () => changes++);
	assert.equal(render(history)[0].text, 'Used a tool');
	assert.deepEqual(requests, []);
	assert.equal(render(thread)[0].text, 'Used a tool');
	render(thread);
	assert.deepEqual(requests, [['read']]);
	await labels.complete({ active: 'Reviewing changes', completed: 'Reviewed changes' });
	await turnTask();
	assert.equal(changes, 1);
	assert.equal(render(thread)[0].text, 'Reviewing changes');
	input.push({ type: 'reasoning', itemId: 'r2', turnId, state: [], text: '**Checking test coverage**' });
	assert.equal(render(thread)[0].text, 'Reviewing changes');
	assert.equal(render(history)[0].text, 'Reviewed changes');
	input.push(
		{ type: 'agentMessage', itemId: 'progress', turnId, phase: 'commentary', text: 'Found a regression.' },
		{ type: 'toolCall', itemId: 'test', toolCallId: 'b', turnId, name: 'shell-command', argumentsJson: '{}' },
	);
	assert.deepEqual(render(history).map(item => item.id), ['r1', 'progress', 'test']);
	assert.equal(requests.length, 1);
});

for (const kind of ['Code', 'Cowork'] as const) test(`${kind} keeps execution summaries when AI is disabled or title generation fails`, async () => {
	const source = snapshot('A', 1, true);
	const turn = { ...source.thread.turns[0], status: 'running' as const };
	const { turnId } = turn;
	const f = fixture(kind, async () => ({ ...source, thread: { ...source.thread, turns: [turn] }, updates: [] }));
	using resources = f.resources;
	f.contextKeys.setContext(IsSessionsWindowContext.key, true);
	await f.model.initialize();
	const items = chatTranscriptListItems(['a', 'b'].map(id => ({
		type: 'item', entryId: id, turnId, transient: false,
		item: { type: 'toolCall', turnId, itemId: id, toolCallId: id, name: 'read_file', argumentsJson: '{}' },
	})));
	const labels = new DeferredPromise<{ active: string; completed: string; }>();
	let requests = 0;
	f.chat.generateActivityTitle = async () => {
		if (++requests === 1) return labels.p;
		throw new Error('No title available');
	};
	const render = () => f.model.presentTranscript(items)[0];
	const baseline = render();
	assert.equal(baseline.toolGroup?.calls.length, 2);
	assert.equal(requests, 1);
	let refreshed = false;
	resources.add(f.model.onDidChange(() => refreshed = true));
	await f.configuration.write(JSON.stringify({ [ChatAIDisabledSettingId]: true }));
	assert.equal(refreshed, true);
	assert.deepEqual(render(), baseline);
	refreshed = false;
	await labels.complete({ active: 'Late title', completed: 'Late title' });
	await turnTask();
	assert.equal(refreshed, false);
	assert.deepEqual(render(), baseline);
	assert.equal(requests, 1);
	await f.configuration.write('{}');
	assert.deepEqual(render(), baseline);
	await turnTask();
	assert.deepEqual(render(), baseline);
	assert.equal(requests, 2);
	if (kind === 'Code') {
		f.contextKeys.setContext(IsSessionsWindowContext.key, false);
		assert.equal(f.model.presentTranscript(items), items);
	}
});

test('an interrupted activity ignores late labels and never combines tools across an approval or a reply', async () => {
	const titles = new ChatActivityTitles();
	const thread = snapshot('A', 1, true).thread;
	const turn = thread.turns[0];
	const { turnId } = turn;
	const items = chatTranscriptListItems(['a', 'b', 'c'].map(id => ({
		type: 'item', turnId, entryId: id, transient: false,
		item: { type: 'toolCall', itemId: id, turnId, toolCallId: id, name: 'read_file', argumentsJson: '{}' },
	})));
	const labels = new DeferredPromise<{ active: string; completed: string; }>();
	let updates = 0;
	const render = (status: Turn['status']) => titles.present(items, { ...thread, turns: [{ ...turn, status }] },
		{ generateActivityTitle: () => labels.p }, () => updates++);
	assert.equal(render('running').length, 1);
	const interrupted = render('interrupted');
	await labels.complete({ active: 'Late title', completed: 'Late title' });
	await turnTask();
	assert.equal(updates, 0);
	assert.equal(render('interrupted')[0].text, interrupted[0].text);
	const approval = { ...items[1], toolInvocation: { ...items[1].toolInvocation!, waitingFor: 'approval' as const } };
	const rows = titles.present([items[0], approval, items[2], {
		id: 'note', type: 'agentMessage', text: 'Found missing tests.', transient: false,
	}, { ...items[0], id: 'next' }], thread, {}, () => assert.fail());
	assert.deepEqual(rows.map(row => row.id), ['a', 'b', 'c', 'note', 'next']);
	assert.equal(rows[1], approval);
	assert.equal(rows[3].text, 'Found missing tests.');
});

function messageHistory(threadId: string, sequence: number, text: string): ThreadRead {
	const value = snapshot(threadId, sequence, true);
	const item = { type: 'agentMessage' as const, itemId: 'shared-id', turnId: 'shared-turn', text };
	return {
		thread: { ...value.thread, turns: [{ ...value.thread.turns[0], turnId: item.turnId, status: 'completed', items: [item] }] },
		transcript: { ...value.transcript, entries: [{ type: 'item', entryId: 'item:shared-id', turnId: item.turnId, item: { ...item }, transient: false }] },
	};
}

function fixture(kind: 'Code' | 'Cowork', subscribe?: (threadId: string) => Promise<ThreadSubscription>, waiting = false, routed = false, skillService?: IPromptsService, otherScope?: ISessionProviderScope, recovery?: IAppServerConnectionRecovery) {
	const resources = new DisposableStore();
	const updates = resources.add(new Emitter<ThreadUpdateEnvelope>());
	const transcripts = resources.add(new Emitter<ThreadTranscriptUpdateEnvelope>());
	const offers = resources.add(new Emitter<AgentInteractionOffer>());
	const connection = resources.add(new Emitter<AppServerConnectionState>());
	const starts: SessionOperationInput<'startTurn'>[] = [];
	const queues: Parameters<IAgentTurnService['enqueue']>[0][] = [];
	const steers: SessionOperationInput<'steerTurn'>[] = [];
	const consults: SessionOperationInput<'consultAdvisor'>[] = [];
	const compacts: SessionOperationInput<'compactContext'>[] = [];
	const historyRequests: (ThreadSnapshotHistory | undefined)[] = [];
	let generation = 1;
	const threadApi = {
		...createDisconnectedAgentThreadService(async operation => { throw new Error(`Unexpected ${operation}`); }), onDidOfferInteraction: offers.event, onDidUpdateThread: updates.event, onDidUpdateThreadTranscript: transcripts.event,
		read: async ({ threadId, history }: { threadId: string; history?: ThreadSnapshotHistory; }) => {
			historyRequests.push(history);
			return snapshot(threadId, 1, waiting);
		},
		subscribe: async ({ threadId, history }: { threadId: string; afterSequence: number; history?: ThreadSnapshotHistory; }) => {
			historyRequests.push(history);
			return subscribe ? subscribe(threadId) : { ...snapshot(threadId, 1, waiting), updates: [] };
		},
		unsubscribe: async () => { },
		readContext: async (_params: { sessionId: string; threadId: string; }): Promise<{ context: AgentContextUsage; }> => ({ context: { estimatedTokens: 0, categories: [] } }),
	};
	const modelApi = { readAdvisorDefault: async (): Promise<AdvisorConfig | null> => ({ model: { provider: 'provider', model: 'advisor' }, enabled: true, maxCalls: 3, maxOutputTokens: 2048 }) } as IAgentModelsService;
	const turnApi = {
		_serviceBrand: undefined,
		onDidChangeQueue: Event.None,
		askInline: async () => { throw new Error('Unexpected inline question in this fixture'); },
		startReview: async () => { throw new Error('Unexpected review in this fixture'); },
		start: async (input: SessionOperationInput<'startTurn'>) => { starts.push(input); return { turnId: 'started', sequence: 2 }; }, enqueue: async (input: Parameters<IAgentTurnService['enqueue']>[0]) => { queues.push(input); return { sessionId: input.sessionId, threadId: input.threadId, commandId: input.commandId, revision: 1, execution: 'agent', text: '', contextCount: 0, status: 'pending' as const }; }, editQueued: async () => { throw new Error('Unexpected queue edit'); }, cancelQueued: async () => { throw new Error('Unexpected queue cancel'); }, listQueued: async () => ({ messages: [] }), steer: async (input: SessionOperationInput<'steerTurn'>) => { steers.push(input); return { turnId: input.turnId, sequence: 2 }; }, consultAdvisor: async (input: SessionOperationInput<'consultAdvisor'>) => { consults.push(input); return { turnId: 'consultation', sequence: 2 }; }, compact: async (input: SessionOperationInput<'compactContext'>) => { compacts.push(input); return { turnId: 'compacted', sequence: 2 }; }, interrupt: async () => ({ sequence: 2 }), resolveInteraction: async () => ({ sequence: 2 })
	} as IAgentTurnService;
	const execution: IAgentExecutionSettingsService = { _serviceBrand: undefined, onDidChange: Event.None, read: async () => ({ revision: 1, settings: { approvalMode: 'manual', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' } }), configure: async () => { } };
	const appServer = { _serviceBrand: undefined, isAvailable: true, recovery, get connectionGeneration() { return generation; }, getConnectionState: async () => 'ready', onConnectionState: connection.event, getSlashCommands: async () => [] } as IAppServerApi;
	const changeUpdates = resources.add(new Emitter<TurnChangesUpdate>());
	const changeApi = { onDidChange: changeUpdates.event, list: async () => ({ changeSets: [] }), summary: async () => ({ sequence: 1, revision: 'initial', statistics: { files: 0, additions: 0, deletions: 0 }, repositories: [], warnings: [] }) } as unknown as ITurnChangesApi;
	const configuration = resources.add(new TestConfigurationService());
	const sessionApi = createDisconnectedAgentSessionService(async operation => { throw new Error(`Unexpected ${operation}`); });
	const chat = resources.add(new ChatService(modelApi, sessionApi, threadApi, turnApi, changeApi, appServer, configuration));
	const scope = { services: { chat }, identity: (value: string) => value, backendIdentity: (value: string) => value, assertCurrent() { } } as unknown as ISessionProviderScope;
	const routedChat = routed ? resources.add(new SessionsChatService({ onDidChangeScopes: Event.None, getScopes: () => otherScope ? [scope, otherScope] : [scope], getScope: () => scope } as unknown as ISessionProviderScopeService)) : chat;
	const prompts = skillService ?? { onDidChangeSkills: Event.None, findAgentSkills: async () => [] } as unknown as IPromptsService;
	const models = {
		onDidChangeModels: Event.None, listModels: async () => [], listModelCatalog: async () => [], isModelVisible: () => true,
		readModelAvailability: async () => ({ selected: 'unknown', configuredDefault: null, defaultAvailability: 'unknown' }),
		readModelDefaults: async () => ({ revision: 1, model: null, reasoningEffort: null }),
	} as unknown as ILanguageModelsService;
	const preferences: INativeChatModelPreferencesService = {
		_serviceBrand: undefined,
		onDidChangeModels: Event.None,
		getDefaultNewChatModel: () => undefined,
		rememberSelectedModel: () => undefined,
		isModelVisible: () => true,
		setModelVisible: async () => undefined,
	};
	const artifacts = observableValue<readonly ISessionArtifact[]>('session artifacts', []);
	const session: ISession = createSession({ artifacts, sessionId: 'session', title: 'Session', status: 'active', workspace: { authorityId: 'local', root: '/workspace' }, nextApprovalMode: 'manual', chats: [{ threadId: 'A', origin: { type: 'root' }, status: 'active' }, { threadId: 'B', origin: { type: 'fork', parentThreadId: 'A', parentSequence: 1 }, status: 'active' }] });
	// Tests select a thread explicitly. An empty catalog keeps fork-version reads out of transcript tests.
	const sessions = { ...testSessionLookup, sendRequest: submitTestTurn(routedChat), onDidChange: Event.None, sessions: [], untitledSessions: [] } as unknown as ISessionsManagementService;
	const selection = { kind: 'session' as const, active: { session, threadId: 'A' } };
	const stored = new Map<string, string>();
	const storage = {
		onDidChangeValue: Event.None,
		flush: async () => { },
		get: (key: string) => stored.get(key),
		store: (key: string, value: string | undefined) => value === undefined ? stored.delete(key) : stored.set(key, value),
		remove: (key: string) => stored.delete(key),
	} as unknown as IStorageService;
	const commands = { executeCommand: async () => { throw new Error('Unexpected command in this fixture'); } } as unknown as ICommandService;
	const contextKeys = resources.add(new ContextKeyService());
	AgentWindowModeContext.bindTo(contextKeys).set(kind === 'Code' ? 'code' : 'chat');
	const services = recovery ? resources.add(new InstantiationService()) : undefined;
	if (services) {
		IsPhoneLayoutContext.bindTo(contextKeys).set(true);
		services.registerInstance(IAppServerApi, appServer);
		services.registerInstance(IContextKeyService, contextKeys);
	}
	const model = resources.add(kind === 'Code' ? new ChatWidgetModel({ selection }, routedChat, sessions, prompts, models, execution, configuration, storage, commands, contextKeys, services) : new AshChatModel(selection, 'session', sessions, routedChat, prompts, models, execution, configuration, storage, commands, undefined, preferences, services));
	return { resources, model, configuration, storage, commands, artifacts, contextKeys, chat, routedChat, models, prompts, executionSettings: execution, threadApi, turnApi, changeApi, changeUpdates, modelApi, execution, starts, queues, steers, consults, compacts, historyRequests, updates, transcripts, offers, session, sessions, reconnect: () => { generation++; connection.fire('ready'); } };
}

async function turnTask(): Promise<void> { await new Promise(resolve => setTimeout(resolve, 0)); }
async function waitFor(condition: () => boolean): Promise<void> { for (let i = 0; i < 200 && !condition(); i++) await turnTask(); assert.ok(condition(), 'expected deferred operation reached'); }
function approval(requestId: string): AgentInteractionOffer { return { connectionGeneration: 1, sessionId: 'session', threadId: 'A', turnId: 'turn-A', interaction: { requestId, request: { type: 'approval', request: { reason: requestId, capabilities: [{ kind: 'fileWrite', scope: '/owned/file' }] } } } }; }

test('Code exposes /review and dispatches it for the originating Thread', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	f.contextKeys.setContext('isSessionsWindow', true);
	const executions: unknown[][] = [];
	f.commands.executeCommand = async <T>(command: string, ...args: unknown[]) => {
		executions.push([command, ...args]);
		return undefined as T;
	};
	await f.model.initialize();
	assert.ok(f.model.slashCommands.some(command => command.name === 'review'));
	await f.model.executeServerCommand('review', 'Check edge cases');
	assert.equal(executions.length, 1);
	const [command, resource, focus] = executions[0]!;
	assert.equal(command, 'sessions.codeReview.run');
	assert.match(String(resource), /^ash-session:\/session\?thread(?:=|%3D)A$/u);
	assert.equal(focus, 'Check edge cases');
	assert.equal(f.starts.length, 0);
});

test('Chat loads only requested Turn details and ignores a superseded revision', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	const summary: TurnChangeSetSummary = {
		changeSetId: 'capture', sessionId: 'session', threadId: 'A', turnId: 'turn-A', repositoryId: 'repository',
		statistics: { files: 1, additions: 1, deletions: 0 }, captureState: 'sealed', messageState: 'unconfigured',
		commitState: 'idle', committedPaths: [], dependencies: [], externalDependencyPaths: [], warnings: [], conflictPaths: [], revision: 1,
	};
	const newer = { ...summary, revision: 2 };
	const original = new DeferredPromise<TurnChangeDetails>();
	const current = new DeferredPromise<TurnChangeDetails>();
	let reads = 0;
	f.changeApi.list = async () => ({ changeSets: [summary, { ...summary, changeSetId: 'other', turnId: 'other' }] });
	f.changeApi.read = async ({ changeSetId }) => {
		assert.equal(changeSetId, 'capture');
		return ++reads === 1 ? original.p : current.p;
	};
	await f.model.initialize();
	await waitFor(() => f.model.changeSets.length === 2);
	const bound = f.model.host.chat.get()!;
	assert.equal(bound, f.session.getChat('A'));
	assert.equal(bound.changesets.get()?.length, 2);
	assert.equal(bound.changesets.get()?.[0]?.isLoadingChanges.get(), true);
	assert.equal(reads, 0);
	assert.equal(f.model.requestTurnChangeDetails(summary), undefined);
	assert.equal(f.model.requestTurnChangeDetails(summary), undefined);
	assert.equal(reads, 1);
	f.changeUpdates.fire({ sessionId: 'session', threadId: 'A', changeSets: [newer] });
	assert.equal(reads, 1);
	assert.equal(f.model.requestTurnChangeDetails(newer), undefined);
	assert.equal(reads, 2);
	await original.complete({ summary, files: [] });
	assert.equal(f.model.turnChangeDetails(summary.changeSetId), undefined);
	await current.complete({ summary: newer, files: [{ path: 'file.ts', kind: 'modified', binary: false, additions: 1, deletions: 0 }] });
	await waitFor(() => f.model.turnChangeDetails(summary.changeSetId)?.summary.revision === 2);
	assert.deepEqual(f.model.requestTurnChangeDetails(newer)?.summary, newer);
	assert.equal(bound.changesets.get()?.[0]?.isLoadingChanges.get(), false);
	assert.deepEqual(bound.changes.get().map(change => change.summary.revision), [2]);
	assert.equal(bound.checkpoints.get(), undefined);
	assert.equal(f.session.getChat('B')?.changesets.get(), undefined);
	assert.equal(reads, 2);
	const adapter = chatTurnChanges(bound)!;
	const pending = new DeferredPromise<{ changeSets: TurnChangeSetSummary[]; }>();
	f.changeApi.list = async () => pending.p;
	const refresh = adapter.refresh(f.routedChat);
	f.changeUpdates.fire({ sessionId: 'session', threadId: 'A', changeSets: [newer] });
	await pending.complete({ changeSets: [] });
	await refresh;
	assert.deepEqual(bound.changesets.get()?.map(set => set.id), ['capture']);
	f.changeApi.list = async () => ({ changeSets: [] });
	await adapter.refresh(f.routedChat);
	assert.deepEqual(bound.changesets.get(), []);
	assert.equal(f.model.turnChangeDetails('capture'), undefined);
});

test('Code Chat sends an unassigned conversation mention to the exact Agent role', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	IsSessionsWindowContext.bindTo(f.contextKeys).set(true);
	const bot: RoleBot = { kind: 'role', role: { type: 'exact', name: 'lint', source: { type: 'user' } }, description: 'Checks style' };
	f.sessions.listAgentBots = async target => {
		assert.deepEqual(target, { sessionId: 'session' });
		return [bot];
	};
	await f.model.send('@lint Check style');
	assert.equal(f.starts.length, 1);
	const [turn] = f.starts;
	assert.equal(turn?.sessionId, 'session');
	assert.equal(turn.threadId, 'A');
	assert.ok(turn.input.some(item => item.type === 'text' && item.text === '@lint Check style'));
	assert.ok(turn.input.some(item => item.type === 'context' && item.content.includes(JSON.stringify(bot.role))));
});

test('a Reviewer thread opened in Code Chat still uses its role for follow-ups', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	IsSessionsWindowContext.bindTo(f.contextKeys).set(true);
	const received: string[] = [];
	f.sessions.getThreadRequestHandler = thread => thread.threadId === 'A' ? {
		ownsThread: () => true,
		submit: async (current, { text }) => { received.push(current.threadId, text); },
	} : undefined;
	await f.model.send('Explain the finding');
	assert.deepEqual(received, ['A', 'Explain the finding']);
	assert.equal(f.starts.length, 0);
	f.sessions.listAgentBots = async () => [{ kind: 'role', role: BotAgentRole.Reviewer, description: 'Reviews changes' }];
	await f.model.send('@Reviewer Expand on it');
	assert.deepEqual(received, ['A', 'Explain the finding']);
	assert.equal(f.starts[0]?.threadId, 'A');
});

test('a different host becoming ready leaves the current conversation subscribed', async () => {
	const remote = fixture('Code');
	using remoteResources = remote.resources;
	const scope = { services: { chat: remote.chat } } as unknown as ISessionProviderScope;
	const local = fixture('Code', undefined, false, true, undefined, scope);
	using localResources = local.resources;
	await Promise.all([local.model.initialize(), remote.model.initialize()]);
	const reads = local.historyRequests.length;
	const remoteReads = remote.historyRequests.length;
	remote.reconnect();
	await waitFor(() => remote.historyRequests.length > remoteReads);
	assert.equal(local.historyRequests.length, reads);
	assert.equal(local.model.state, 'ready');
	local.reconnect();
	await waitFor(() => local.historyRequests.length > reads);
	assert.equal(local.historyRequests.length, reads + 1);
});

test('reconnecting renews a subscription while the retired request is still pending', async () => {
	const old = new DeferredPromise<ThreadSubscription>();
	let calls = 0;
	const f = fixture('Code', threadId => ++calls === 1 ? old.p : Promise.resolve({ ...snapshot(threadId, 2), updates: [] }));
	using resources = f.resources;
	await waitFor(() => calls === 1);
	f.reconnect();
	await waitFor(() => f.model.thread?.sequence === 2);
	await old.complete({ ...snapshot('A'), updates: [] });
	await f.model.initialize();
	assert.equal(f.model.state, 'ready');
	assert.equal(f.model.thread?.sequence, 2);
});

test('reconnect reconciles a live update received before applying the subscription snapshot', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	await f.model.initialize();
	const subscription = new DeferredPromise<ThreadSubscription>();
	const refresh = new DeferredPromise<ThreadRead>();
	let cursor: number | undefined;
	let refreshing = false;
	f.threadApi.subscribe = ({ afterSequence }) => {
		cursor = afterSequence;
		return subscription.p;
	};
	f.threadApi.read = () => {
		refreshing = true;
		return refresh.p;
	};
	const live: ThreadUpdateEnvelope = { sessionId: 'session', threadId: 'A', durableSequence: 3, update: { type: 'committed', event: { type: 'turnCompleted', turnId: 'shared-turn' } } };
	const stale = messageHistory('A', 2, 'Earlier response');
	const current = messageHistory('A', 3, 'Completed response');
	f.reconnect();
	await waitFor(() => cursor !== undefined);
	assert.equal(cursor, 1);
	// The following notification can be dispatched after resolving the RPC but
	// before its Promise continuations apply the subscription snapshot.
	const delivery = subscription.complete({ ...stale, updates: [{ ...live, durableSequence: 2 }, live] });
	f.updates.fire(live);
	await delivery;
	await waitFor(() => refreshing);
	assert.notEqual(f.model.thread?.sequence, 2);
	await refresh.complete(current);
	await f.model.initialize();
	await waitFor(() => f.model.state === 'ready' && f.model.thread?.sequence === 3);
	f.transcripts.fire({ sessionId: 'session', threadId: 'A', durableSequence: 2, revision: 2, changes: [{ type: 'upsert', entry: stale.transcript.entries[0] }] });
	assert.deepEqual(f.model.items.map(item => item.text), ['Completed response']);
});

test('context usage follows response measurements, including during a running turn', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		const f = fixture('Code');
		using resources = f.resources;
		const usage = () => f.model.inputState.contextUsage;
		const live = snapshot('A', 2, true);
		const turn: Turn = { ...live.thread.turns[0], status: 'running' };
		let current: ThreadRead = { ...live, thread: { ...live.thread, turns: [turn] } };
		f.threadApi.read = async () => current;
		let context: AgentContextUsage = { estimatedTokens: 100, allocation: { autoCompactAt: 800, contextWindow: 1000 }, categories: [] };
		let reads = 0;
		let unavailable = false;
		f.threadApi.readContext = async () => {
			reads++;
			if (unavailable) throw new Error('Inspection unavailable');
			return { context };
		};
		const refresh = async (type: 'turnAccepted' | 'modelUsageRecorded' | 'threadHistoryMoved') => {
			const sequence = current.thread.sequence + 1;
			current = { thread: { ...current.thread, sequence }, transcript: { ...current.transcript, revision: sequence, durableSequence: sequence } };
			f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: sequence, update: { type: 'committed', event: { type } } });
			await setImmediate();
			mock.timers.tick(100);
			await setImmediate();
		};
		await f.model.initialize();
		mock.timers.tick(100);
		assert.equal(reads, 0, 'empty threads do not need a prompt estimate');
		await f.model.send('First input');
		mock.timers.tick(100);
		await setImmediate();
		assert.equal(reads, 1);
		assert.equal(usage(), undefined, 'an estimated prompt alone is not response usage');

		context = { ...context, estimatedTokens: 200, latestRequest: { usedTokens: 180 } };
		await refresh('modelUsageRecorded');
		assert.equal(f.model.canInterrupt, true);
		assert.equal(usage()?.estimatedTokens, 200);
		const first = usage();
		current = { ...current, thread: { ...current.thread, turns: [{ ...turn, status: 'completed' }, { ...turn, turnId: 'follow-up' }] } };
		context = { ...context, estimatedTokens: 300, latestRequest: null };
		await refresh('turnAccepted');
		assert.equal(usage(), first, 'a pending follow-up keeps the previous reading');
		context = { ...context, estimatedTokens: 400, latestRequest: { usedTokens: 380 } };
		unavailable = true;
		await refresh('modelUsageRecorded');
		assert.equal(usage(), first, 'a transient inspection failure keeps the previous reading');
		unavailable = false;
		await refresh('modelUsageRecorded');
		assert.equal(usage()?.estimatedTokens, 400);
		const second = usage();
		await refresh('modelUsageRecorded');
		assert.equal(usage(), second, 'an unchanged measurement keeps its snapshot');
		current = snapshot('A', current.thread.sequence);
		await refresh('threadHistoryMoved');
		assert.equal(usage(), undefined);
	} finally { mock.timers.reset(); }
});

test('context estimates coalesce submission snapshots and retire pending work with the Thread', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		const f = fixture('Code', async threadId => ({ ...messageHistory(threadId, 1, 'Reply'), updates: [] }));
		using resources = f.resources;
		f.threadApi.read = async ({ threadId }) => messageHistory(threadId, 2, 'New reply');
		const usage = () => f.model.inputState.contextUsage;
		const requests: string[] = [];
		const pending = new DeferredPromise<Awaited<ReturnType<typeof f.threadApi.readContext>>>();
		f.threadApi.readContext = async ({ threadId }: { threadId: string; }) => {
			requests.push(threadId);
			return threadId === 'A' ? pending.p : { context: { estimatedTokens: 50, categories: [], latestRequest: { usedTokens: 45 } } };
		};
		await f.model.initialize();
		await f.model.send('First input');
		await f.model.send('Second input');
		assert.deepEqual(requests, []);
		mock.timers.tick(100);
		assert.deepEqual(requests, ['A']);
		await f.model.selectThread({ session: f.session, threadId: 'B' });
		await pending.complete({ context: { estimatedTokens: 999, categories: [], latestRequest: { usedTokens: 950 } } });
		await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
		assert.equal(usage(), undefined, 'A retired Thread cannot supply the new estimate');
		mock.timers.tick(100);
		await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
		assert.deepEqual(requests, ['A', 'B']);
		assert.equal(usage()?.estimatedTokens, 50);
		await f.model.send('Pending estimate');
		resources.dispose();
		mock.timers.tick(200);
		assert.deepEqual(requests, ['A', 'B']);
	} finally { mock.timers.reset(); }
});

function creationDraftFixture(kind: ChatCreationKind = 'docs', creationDocumentId?: string) {
	const f = fixture('Cowork');
	f.model.dispose();
	const draft: ISessionComposerState = { untitledSessionId: 'creation-draft', mode: 'chat', title: 'New Chat', creationKind: kind, creationDocumentId, model: undefined, agent: undefined, workspace: { type: 'current' } };
	let drafts = [draft];
	let backgroundSends = 0;
	const materialized = observableValue<ReadonlyMap<string, { sessionId: string; threadId: string; }>>('creation materialization', new Map());
	const sessions = {
		...testSessionLookup,
		sendRequest: submitTestTurn(f.routedChat),
		onDidChange: Event.None, sessions: [], get untitledSessions() { return drafts; }, getSessionReplacement: (id: string) => materialized.get().get(id),
		materializeUntitledSession: async () => ({ session: f.session, threadId: 'A' }),
		setUntitledSessionCreationKind: (_id: string, creationKind: ChatCreationKind | undefined) => {
			drafts = drafts.map(value => ({ ...value, creationKind }));
			return true;
		},
		promoteUntitledSession: (_id: string, active: { session: ISession; threadId: string; }) => {
			writePendingCreationKind(f.storage, active, drafts[0]?.creationKind);
			drafts = [];
			materialized.set(new Map([[draft.untitledSessionId, { sessionId: 'session', threadId: 'A' }]]));
		},
		completeBackgroundSend: () => { backgroundSends++; drafts = [{ ...draft, creationKind: undefined }]; },
	} as unknown as ISessionsManagementService;
	class RetainedChat extends AshChatModel {
		template?: { instruction: string; resource: URI | undefined; ready?: Promise<void>; };
		protected override captureArtifactDraft() { return this.template ?? super.captureArtifactDraft(); }
		retarget(selection: ChatWidgetSelection): void { this.bindSelection(selection); }
	}
	const open = (selection: ChatWidgetSelection) => f.resources.add(new RetainedChat(selection, 'session', sessions, f.chat, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, undefined, undefined));
	const model = open({ kind: 'untitled', session: draft });
	return { ...f, model, open, sessions, draft, get backgroundSends() { return backgroundSends; } };
}

test('a missing prepared thread leaves the first request unsent and preserves its draft for manual retry', async () => {
	const f = creationDraftFixture(); using resources = f.resources;
	await f.model.initialize();
	const invalidated: string[] = [];
	f.sessions.invalidatePreparedThread = (id, active) => {
		assert.equal(id, f.draft.untitledSessionId);
		invalidated.push(active.threadId);
	};
	const read = f.threadApi.read;
	f.threadApi.read = async () => { throw new ChatThreadNotFoundError(); };
	await assert.rejects(f.model.send('Write a guide'), ChatThreadNotFoundError);
	assert.deepEqual(invalidated, ['A']);
	assert.equal(f.model.untitledSessionId, f.draft.untitledSessionId);
	assert.equal(f.starts.length, 0);
	f.threadApi.read = read;
	await f.model.send('Write a guide');
	assert.equal(f.starts.length, 1);
});

function creationHistory(status: Turn['status'] = 'completed', kind = 'docs', replies?: readonly Extract<ThreadItem, { type: 'agentMessage'; }>[]): ThreadRead {
	const base = messageHistory('A', 3, 'Unused');
	const items: ThreadItem[] = [
		{ type: 'userContext', itemId: 'creation-context', turnId: 'shared-turn', name: `ash.creation.${kind}`, content: 'Accepted intent' },
		...(replies ?? [{ type: 'agentMessage', itemId: 'document', turnId: 'shared-turn', text: '# Document\n\nComplete body', phase: 'final_answer' }]),
	];
	return {
		...base,
		thread: { ...base.thread, turns: [{ ...base.thread.turns[0]!, status, items }] },
		transcript: { ...base.transcript, entries: items.map(item => ({ type: 'item', entryId: `item:${item.itemId}`, turnId: 'shared-turn', item, transient: status !== 'completed' })) },
	};
}

test('Chat treats streaming text appends like the full transcript until the turn completes', async () => {
	const history = creationHistory('running', 'docs', [{ type: 'agentMessage', itemId: 'reply', turnId: 'shared-turn', text: 'Checking' }]);
	const f = fixture('Cowork', async () => ({ ...history, updates: [] }));
	using resources = f.resources;
	await f.model.initialize();
	const progress: boolean[] = [];
	using presentation = f.model.onDidChangePresentation(update => {
		if (update) progress.push(update.item.isResponseProgress === true);
	});
	f.transcripts.fire({
		sessionId: 'session', threadId: 'A', durableSequence: 3, revision: 4,
		changes: [{ type: 'appendAgentText', entryId: 'item:reply', text: ' files' }],
	});
	assert.deepEqual(progress, [true]);
	assert.equal(f.model.items.at(-1)?.isResponseProgress, true);
});

test('Compact Ash Chat keeps project drafts ready and reuses catalog setup across navigation', async () => {
	const history = new DeferredPromise<ThreadSubscription>();
	const f = fixture('Cowork', async threadId => threadId === 'B' ? history.p : { ...snapshot(threadId), updates: [] });
	using resources = f.resources;
	f.model.dispose();
	const catalog = new DeferredPromise<readonly ModelCatalogEntry[]>();
	let catalogReads = 0;
	let approvalReads = 0;
	f.models.listModelCatalog = () => { catalogReads++; return catalog.p; };
	const execution: IAgentExecutionSettingsService = { ...f.execution, read: () => { approvalReads++; return f.execution.read(); } };
	const entry: ModelCatalogEntry = { model: { provider: 'provider', model: 'chat' }, displayName: 'Chat', longContext: null };
	const draft: ISessionComposerState = { untitledSessionId: 'plain', mode: 'chat', title: '', workspace: { type: 'current' }, model: entry.model, agent: undefined };
	class RetainedChat extends AshChatModel {
		retarget(selection: ChatWidgetSelection): void { this.bindSelection(selection); }
	}
	using model = new RetainedChat({ kind: 'untitled', session: draft }, 'compact', f.sessions, f.chat, f.prompts, f.models, execution, f.configuration, f.storage, f.commands, f.contextKeys, undefined);
	assert.deepEqual([model.state, model.inputState.inputBlocked], ['ready', true]);
	const projectDraft = { ...draft, untitledSessionId: 'project-draft', projectId: 'project' };
	model.retarget({ kind: 'untitled', session: projectDraft });
	assert.deepEqual([model.untitledSessionId, model.state, catalogReads, approvalReads], ['project-draft', 'ready', 1, 1]);
	const initialization = DeferredPromise.fromPromise(model.initialize());
	await turnTask();
	assert.equal(initialization.isSettled, false);
	await catalog.complete([entry]);
	await initialization.p;
	assert.equal(model.inputState.inputBlocked, false);

	model.retarget({ kind: 'session', active: { session: f.session, threadId: 'B' } });
	const loadingHistory = model.initialize();
	assert.equal(model.state, 'loading');
	model.retarget({ kind: 'untitled', session: { ...projectDraft, untitledSessionId: 'next-draft' } });
	assert.deepEqual([model.untitledSessionId, model.state, model.inputState.inputBlocked], ['next-draft', 'ready', false]);
	await history.complete({ ...snapshot('B'), updates: [] });
	await Promise.all([loadingHistory, model.initialize()]);
	assert.deepEqual([model.untitledSessionId, model.state, catalogReads, approvalReads], ['next-draft', 'ready', 1, 1]);
});

test('Chat creation contexts use stable names and actionable directions for all choices', () => {
	assert.deepEqual(chatCreationKinds, ['docs', 'slides', 'design', 'sheet', 'whiteboard', 'data', 'motion']);
	for (const kind of chatCreationKinds) {
		assert.equal(isChatCreationKind(kind), true);
		const context = getChatCreationContext(kind);
		assert.equal(context.name, `ash.creation.${kind}`);
		assert.ok(context.content.length > 100);
	}
	assert.equal(isChatCreationKind('unknown'), false);
	assert.equal(isChatCreationKind(undefined), false);
	assert.match(getChatCreationContext('docs').content, /complete, standalone Markdown document/);
	assert.match(getChatCreationContext('docs').content, /without an outer code fence/);
	assert.match(getChatCreationContext('docs').content, /editable Word document \(\.docx\)/);
});

for (const mode of ['Code', 'Cowork'] as const) test(`${mode} hides profile and artifact contexts in restored and live transcripts without dropping user attachments`, async () => {
	const history = messageHistory('A', 1, 'Reply');
	const turnId = 'shared-turn';
	const context = (name: string, itemId: string, sourceUrl?: string) => ({
		type: 'userContext' as const, name, itemId, turnId, content: 'Snapshot', sourceUrl,
	});
	const items: ThreadItem[] = [
		{ ...preferredNameInput('小林'), type: 'userContext', itemId: 'profile', turnId },
		context('ash.profile.preferredName', 'similar-file'),
		context('ash.boundArtifact', 'binding'),
		context('ash.creation.docs', 'creation'),
		context('ash.notes.md', 'file'),
		context('ash.boundArtifact', 'linked', 'https://example.org/file'),
		{ type: 'userMessage', itemId: 'request', turnId, text: '1' },
	];
	const f = fixture(mode, async () => ({
		thread: { ...history.thread, turns: [{ ...history.thread.turns[0], items }] },
		transcript: { ...history.transcript, entries: items.map(item => ({ type: 'item', entryId: item.itemId, turnId, item, transient: false })) },
		updates: [],
	}));
	using resources = f.resources;
	await f.model.initialize();
	assert.deepEqual(f.model.items.map(item => item.id), ['similar-file', 'file', 'linked', 'request']);
	assert.equal(f.model.thread?.turns[0].items.length, items.length);
	f.transcripts.fire({
		sessionId: 'session', threadId: 'A', durableSequence: 1, revision: 2, changes: [
			{ type: 'upsert', entry: { type: 'item', entryId: 'name', turnId, transient: true, item: { ...preferredNameInput('林'), type: 'userContext', itemId: 'name', turnId } } },
			{ type: 'upsert', entry: { type: 'item', entryId: 'live', turnId, transient: true, item: context('ash.boundArtifact', 'live') } },
			{ type: 'upsert', entry: { type: 'item', entryId: 'extra', turnId, transient: true, item: context('ash.boundArtifact.txt', 'extra') } },
		]
	});
	assert.deepEqual(f.model.items.map(item => item.id), ['similar-file', 'file', 'linked', 'request', 'extra']);
});

test('Chat excludes discovered models without a context window and blocks a saved selection until a usable model is chosen', async () => {
	const f = fixture('Cowork');
	using resources = f.resources;
	await f.model.initialize();
	const missing = { model: { provider: 'kimi-desktop', model: 'no-limit' }, displayName: 'No limit', longContext: null, discovered: true, contextWindow: null };
	const working = { ...missing, model: { provider: 'kimi-desktop', model: 'k2d8-preview' }, displayName: 'K2.8 Preview', contextWindow: 262144 };
	f.models.listModelCatalog = async () => [missing, working];
	f.reconnect();
	await waitFor(() => f.model.models.length > 0);
	assert.deepEqual(f.model.models, [working]);
	await assert.rejects(f.model.selectModel(missing.model), /not available/);
	await f.model.selectModel(working.model);
	f.models.listModelCatalog = async () => [{ ...working, contextWindow: null }];
	f.reconnect();
	await waitFor(() => f.model.models.length === 0);
	assert.equal(f.model.inputState.inputBlocked, true);
	await assert.rejects(f.model.send('1'), /K2.8 Preview has no usable context window/);
	assert.equal(f.starts.length, 0);
	f.models.listModelCatalog = async () => [working];
	f.reconnect();
	await waitFor(() => !f.model.inputState.inputBlocked);
	await f.model.send('1');
	assert.deepEqual(f.starts[0].model, working.model);
});

test('Code sends a restored draft as written when it contains a legacy Chat creation type', async () => {
	const f = creationDraftFixture(); using resources = f.resources;
	f.model.dispose();
	using model = new ChatWidgetModel({ selection: { kind: 'untitled', session: f.draft } }, f.chat, f.sessions, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, f.contextKeys);
	await model.initialize();
	assert.equal(model.creationKind, undefined);
	assert.equal(model.setCreationKind('slides'), false);
	await model.send('Write a guide');
	assert.deepEqual(f.starts[0].input, [{ type: 'text', text: 'Write a guide' }]);
	assert.equal(readPendingCreationKind(f.storage, { session: f.session, threadId: 'A' }), undefined);
});

test('compact Chat submits its host approval setting and respects an explicit conversation choice', async () => {
	const f = fixture('Cowork'); using resources = f.resources;
	const execution: IAgentExecutionSettingsService = {
		...f.execution, read: async () => ({
			revision: 1, settings: { approvalMode: 'auto', commandFileAccess: 'directoryWrite', commandNetworkAccess: 'denied' },
		})
	};
	using model = new AshChatModel({ kind: 'session', active: { session: f.session, threadId: 'A' } }, 'compact',
		f.sessions, f.chat, f.prompts, f.models, execution, f.configuration, f.storage, f.commands, f.contextKeys, undefined);
	await model.initialize();
	assert.equal(model.inputState.approvalMode, 'auto');
	await model.send('Read the current journal issue');
	assert.equal(f.starts[0].approvalMode, 'auto');
	model.selectApprovalMode('manual');
	await model.send('Read the selected articles');
	assert.equal(f.starts[1].approvalMode, 'manual');
});

test('ordinary Chat prepares connected applications on the existing thread without restricting file tools', async () => {
	const f = fixture('Cowork'); using resources = f.resources;
	using services = new InstantiationService();
	const prepared: string[][] = [];
	services.registerInstance(IDocumentControlService, {
		prepareChat: async (sessionId: string, threadId: string) => {
			assert.equal(f.starts.length, 0);
			prepared.push([sessionId, threadId]);
		},
	} as DocumentControlService);
	using model = new AshChatModel({ kind: 'session', active: { session: f.session, threadId: 'A' } }, 'compact',
		f.sessions, f.chat, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, f.contextKeys, undefined, services);
	await model.initialize();
	await model.send('Edit Report.docx and Budget.docx');
	assert.deepEqual(prepared, [['session', 'A']]);
	assert.deepEqual(f.starts[0].input, [{ type: 'text', text: 'Edit Report.docx and Budget.docx' }]);
});

for (const kind of chatCreationKinds) test(`Artifact chat uses mentions and pinned assets without confirmation when creating and editing ${kind}`, async () => {
	const { IArtifactAssetContextService, ArtifactAssetContextService } = await import('../../contrib/assets/browser/artifactAssetContextService.js');
	const { searchArtifactAssets } = await import('../../contrib/assets/browser/artifactAssetSearch.js');
	const asset = { id: 'note', title: 'Brief', text: 'Private text', kind: 'text' as const, pinned: false, addedAt: 1 };
	const collection = { id: 'notes', name: 'Notes', assetIds: new Set([asset.id]) };
	const resource = URI.file('/drafts/work');
	const signal = new AbortController().signal;
	for (const type of ['create', 'bound'] as const) {
		const f = fixture('Cowork'); using resources = f.resources;
		const active = { session: f.session, threadId: 'A' };
		const target = { sessionId: f.session.sessionId, threadId: active.threadId };
		if (type === 'create') writePendingCreationKind(f.storage, active, kind);
		else await saveArtifactSessionBinding(f.storage, { ...target, kind, resource, bindingId: 'first' });
		using services = new InstantiationService();
		using contextService = new ArtifactAssetContextService({
			_serviceBrand: undefined,
			getChatDefaultCollectionId: async id => id === resource.toString() ? collection.id : undefined,
			snapshot: async () => ({ assets: [asset], collections: [collection], pins: new Map([[resource.toString(), collection.id]]) }),
		});
		services.registerInstance(IArtifactAssetContextService, contextService);
		using model = new AshChatModel({ kind: 'session', active }, 'session',
			f.sessions, f.chat, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, f.contextKeys, undefined, services);
		await model.initialize();
		await model.send(type === 'create' ? 'Use @「Brief」' : 'Use the pinned collection', undefined, type === 'create' ? [{ name: '@「Brief」', content: '', artifactAssetId: asset.id }] : undefined);
		const selection = f.starts[0].input[0];
		assert.ok(selection.type === 'toolSelection' && selection.artifact?.type === type);
		assert.equal(selection.artifact.kind, kind);
		assert.ok(selection.artifact.assetGrant);
		assert.doesNotMatch(JSON.stringify(f.starts[0].input), /Private text/u);
		const caller = { ...target, turnId: 'turn', artifact: selection.artifact };
		const wrongKind = kind === 'docs' ? 'design' : 'docs';
		await assert.rejects(searchArtifactAssets(contextService, { ...caller, artifact: { ...caller.artifact, kind: wrongKind } }, '', 0, signal), /unavailable/u);
		assert.deepEqual(await searchArtifactAssets(contextService, caller, '', 0, signal), {
			items: [{ id: 'note', kind: 'text', title: 'Brief', text: 'Private text', collections: type === 'create' ? [] : ['Notes'] }], nextOffset: undefined,
		});
	}
});

test('Slides chat shares only mentioned assets through a private turn context and keeps the pinned collection for later messages', async () => {
	const f = fixture('Cowork'); using resources = f.resources;
	const { IArtifactAssetContextService, ArtifactAssetContextService } = await import('../../contrib/assets/browser/artifactAssetContextService.js');
	const { searchArtifactAssets } = await import('../../contrib/assets/browser/artifactAssetSearch.js');
	const ref = { sessionId: f.session.sessionId, threadId: 'A', bindingId: 'first' };
	await saveArtifactSessionBinding(f.storage, { ...ref, kind: 'slides', resource: URI.parse('ash-artifacts:/slides/deck') });
	using services = new InstantiationService();
	const asset = (id: string, title: string) => ({ id, title, kind: 'text' as const, text: 'confidential ' + id, addedAt: 1, pinned: false });
	const group = { name: 'Trip', id: 'trip', assetIds: new Set(['a', 'b']) };
	const other = { name: 'Coast', id: 'other', assetIds: new Set(['b', 'c']) };
	const assets = [asset('a', 'Inland'), asset('b', 'Trail'), asset('c', 'The lighthouse'), asset('d', 'Unshared')];
	const pins = new Map([['deck', group.id]]);
	using contextService = new ArtifactAssetContextService({
		_serviceBrand: undefined,
		getChatDefaultCollectionId: async id => pins.get(id),
		snapshot: async () => ({ assets, collections: [group, other], pins }),
	});
	services.registerInstance(IArtifactAssetContextService, contextService);
	using model = new AshChatModel({ kind: 'session', active: { session: f.session, threadId: 'A' } }, 'session',
		f.sessions, f.chat, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, f.contextKeys, undefined, services);
	await model.initialize();
	const target = { ...ref, kind: 'slides' as const, documentId: 'deck' };
	const signal = new AbortController().signal;
	assert.equal(await contextService.prepare({ ...target, documentId: 'other-deck' }, 'Design a slide', signal), undefined);
	const defaultKey = await contextService.prepare(target, 'Design a slide', signal);
	assert.ok(defaultKey);
	const message = '请使用@「The lighthouse」 做一张封面';
	await model.send(message, undefined, [{ name: '@「The lighthouse」', content: '', artifactAssetId: 'c' }]);
	const input = f.starts[0].input;
	assert.doesNotMatch(JSON.stringify(input), /confidential|Inland|Unshared/u);
	const selection = input[0];
	assert.ok(selection.type === 'toolSelection' && selection.artifact?.type === 'bound');
	assert.ok(selection.artifact.assetGrant);
	const caller = { ...ref, turnId: 'first-turn', artifact: selection.artifact };
	const search = (assetGrant: string, query = '') => searchArtifactAssets(contextService, { ...caller, artifact: { ...caller.artifact, assetGrant } }, query, 0, signal);
	const row = (id: number, collections: string[]) => ({ id: assets[id].id, title: assets[id].title, kind: 'text', text: assets[id].text, collections });
	assert.deepEqual(await search(selection.artifact.assetGrant), { items: [row(2, [])], nextOffset: undefined });
	await assert.rejects(searchArtifactAssets(contextService, { ...caller, threadId: 'other' }, '', 0, signal), /unavailable/u);
	await assert.rejects(searchArtifactAssets(contextService, { ...caller, turnId: 'other' }, '', 0, signal), /unavailable/u);
	await assert.rejects(searchArtifactAssets(contextService, { ...caller, artifact: { ...caller.artifact, bindingId: 'other' } }, '', 0, signal), /unavailable/u);
	assert.deepEqual(await search(defaultKey), { items: [row(0, ['Trip']), row(1, ['Trip'])], nextOffset: undefined });
	const key = await contextService.prepare(target, 'Use @「Coast」 @「Trail」', signal, [other.id, 'b']);
	assert.ok(key);
	assert.deepEqual(await search(key), { items: [row(1, ['Coast']), row(2, ['Coast'])], nextOffset: undefined });
	other.assetIds.delete('b');
	other.assetIds.add('d');
	assert.deepEqual(await search(key, 'confidential b'), { items: [row(1, [])], nextOffset: undefined });
	assert.deepEqual(await search(key, 'Unshared'), { items: [], nextOffset: undefined });
	pins.delete('deck');
	await assert.rejects(search(defaultKey), /unavailable/u);
	assert.equal(await contextService.prepare(target, 'Design a slide', signal), undefined);
	pins.set('deck', group.id);
	await assert.rejects(search(defaultKey), /unavailable/u);
	const resumed = await contextService.prepare(target, 'Next slide', signal);
	assert.ok(resumed);
	assert.deepEqual(await search(resumed, 'trail'), { items: [row(1, ['Trip'])], nextOffset: undefined });
	pins.delete('deck');
	assert.equal(await contextService.prepare(target, 'mail@example.com', signal), undefined);
	await assert.rejects(contextService.prepare(target, '@「Missing」', signal), /unavailable/u);
	const unpinned = await contextService.prepare(target, '@「Trail」', signal, ['b']);
	assert.ok(unpinned);
	assert.deepEqual(await search(unpinned), { items: [row(1, [])], nextOffset: undefined });
});

test('Artifact chat restores asset IDs across draft edits and never resolves a replacement by title', async () => {
	const { ArtifactAssetContextService } = await import('../../contrib/assets/browser/artifactAssetContextService.js');
	const { restoreChatVariableEntry } = await import('../../../workbench/contrib/chat/common/attachments/chatVariableEntries.js');
	const name = '@「小林」';
	const asset = { id: 'original', title: '小林', text: 'original content', kind: 'text' as const, pinned: false, addedAt: 1 };
	const snapshot = { assets: [asset], collections: [], pins: new Map<string, string>() };
	using service = new ArtifactAssetContextService({ _serviceBrand: undefined, snapshot: async () => snapshot, getChatDefaultCollectionId: async () => undefined });
	const target = { sessionId: 'session', threadId: 'thread', kind: 'docs' as const };
	const signal = new AbortController().signal;
	assert.equal(await service.prepare(target, '请提醒@小林，周一开会', signal), undefined);
	await assert.rejects(service.prepare(target, name, signal), /unavailable/u);
	const draft = await captureChatDraft(name, [{
		kind: 'artifactAsset', id: asset.id + ':occurrence', name, reference: { start: 0, end: name.length },
		resolve: async () => ({ name, content: '' }),
	}]);
	const restored = await resolveChatContextAttachment(restoreChatVariableEntry(draft.contexts[0]));
	assert.equal(restored.artifactAssetId, asset.id);
	asset.title = '新名字';
	const ids = [restored.artifactAssetId!];
	const assetGrant = await service.prepare(target, draft.text, signal, ids);
	const caller = { ...target, turnId: 'turn', artifact: { type: 'create', kind: target.kind, assetGrant } as const };
	assert.deepEqual((await service.resolve(caller)).map(entry => entry.asset.title), ['新名字']);
	snapshot.assets[0] = { ...asset, id: 'replacement', title: '小林' };
	await assert.rejects(service.prepare(target, draft.text, signal, ids), /unavailable/u);
});

test('Artifact chat sends ordinary messages during a library failure and keeps explicit selections and cancellation strict', async () => {
	const { IArtifactAssetContextService, ArtifactAssetContextService } = await import('../../contrib/assets/browser/artifactAssetContextService.js');
	const f = fixture('Cowork'); using resources = f.resources;
	const active = { session: f.session, threadId: 'A' };
	const target = { sessionId: f.session.sessionId, threadId: 'A', bindingId: 'bound', kind: 'docs' as const };
	await saveArtifactSessionBinding(f.storage, { ...target, resource: URI.file('/drafts/work') });
	using services = new InstantiationService();
	const fail = async () => { throw new Error('Library unavailable'); };
	using contextService = new ArtifactAssetContextService({ _serviceBrand: undefined, getChatDefaultCollectionId: fail, snapshot: fail });
	services.registerInstance(IArtifactAssetContextService, contextService);
	using model = new AshChatModel({ kind: 'session', active }, 'session',
		f.sessions, f.chat, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, f.contextKeys, undefined, services);
	await model.initialize();
	await model.send('修正第二段的错字');
	assert.equal(f.starts.length, 1);
	const selection = f.starts[0].input[0];
	assert.ok(selection.type === 'toolSelection' && selection.artifact?.type === 'bound');
	assert.equal(selection.artifact.assetGrant, undefined);
	using fallback = new ArtifactAssetContextService({ _serviceBrand: undefined, getChatDefaultCollectionId: async () => 'pinned', snapshot: fail });
	const bound = { ...target, documentId: 'work' };
	assert.equal(await fallback.prepare(bound, 'mail@example.com', undefined), undefined);
	await assert.rejects(fallback.prepare(bound, '@「Brief」', undefined, ['note']), /unavailable/u);
	using interrupted = new ArtifactAssetContextService({ _serviceBrand: undefined, getChatDefaultCollectionId: async () => { throw canceled(); }, snapshot: fail });
	await assert.rejects(interrupted.prepare(bound, 'Next', undefined), isCancellationError);
});

test('Artifact chat disambiguates duplicate asset names and pages long text without splitting Unicode characters', async () => {
	const { ArtifactAssetContextService } = await import('../../contrib/assets/browser/artifactAssetContextService.js');
	const { searchArtifactAssets } = await import('../../contrib/assets/browser/artifactAssetSearch.js');
	const { artifactAssetReferences, mentionedArtifactAssets } = await import('../../contrib/assets/browser/assetReferences.js');
	const text = '海岸'.repeat(1999) + '🚲' + '🌊'.repeat(12002);
	const asset = { id: 'first', title: 'Trip', text, kind: 'text' as const, pinned: false, addedAt: 1 };
	const snapshot = { assets: [asset, { ...asset, id: 'second', text: 'Private' }], collections: [], pins: new Map<string, string>() };
	const refs = artifactAssetReferences(snapshot);
	assert.notEqual(refs[0].label, refs[1].label);
	assert.ok(mentionedArtifactAssets(['deleted'], refs).missing);
	const prompt = '请使用@「' + refs[0].label + '」的文案';
	using contextService = new ArtifactAssetContextService({ _serviceBrand: undefined, snapshot: async () => snapshot, getChatDefaultCollectionId: async () => undefined });
	const target = { sessionId: 'session', threadId: 'thread', kind: 'sheet' as const };
	const signal = new AbortController().signal;
	const assetGrant = await contextService.prepare(target, prompt, signal, [refs[0].id]);
	const caller = { ...target, turnId: 'turn', artifact: { kind: target.kind, type: 'create', assetGrant } as const };
	const first = await searchArtifactAssets(contextService, caller, '', 0, signal);
	assert.equal(first.nextOffset, 4);
	const rest = await searchArtifactAssets(contextService, caller, '', first.nextOffset, signal);
	assert.equal(rest.nextOffset, undefined);
	const pages = [...first.items, ...rest.items];
	assert.deepEqual(pages.map(page => page.part), [1, 2, 3, 4, 5]);
	assert.ok(pages.every(page => !page.text?.match(/[\uD800-\uDFFF]/u)));
	assert.equal(pages.map(page => page.text).join(''), text);
});

test('Chat captures the selected binding before asynchronous request preparation', async () => {
	const f = fixture('Cowork'); using resources = f.resources;
	const address = { sessionId: f.session.sessionId, threadId: 'A', kind: 'design' } as const;
	await saveArtifactSessionBinding(f.storage, { ...address, resource: URI.file('/drafts/one'), bindingId: 'first' });
	await f.model.initialize();
	const sent = f.model.send('Update the title');
	await saveArtifactSessionBinding(f.storage, { ...address, resource: URI.file('/drafts/two'), bindingId: 'second' });
	await sent;
	assert.deepEqual(f.starts[0].input[0], { type: 'toolSelection', disabled: [], artifact: { type: 'bound', kind: 'design', bindingId: 'first', origin: 'chat' } });
	assert.equal(f.model.toolScope?.artifact?.type === 'bound' && f.model.toolScope.artifact.bindingId, 'second');
});

for (const remove of [false, true]) test(`bound Chat keeps the artifact when the draft type is ${remove ? 'removed' : 'sent'}`, async () => {
	const f = fixture('Cowork'); using resources = f.resources;
	const active = { session: f.session, threadId: 'A' };
	writePendingCreationKind(f.storage, active, 'slides');
	await saveArtifactSessionBinding(f.storage, {
		resource: URI.file('/artifacts/slides'), kind: 'slides', sessionId: f.session.sessionId, threadId: active.threadId,
	});
	await f.model.initialize();
	assert.equal(f.model.creationKind, undefined);
	if (remove) {
		assert.equal(f.model.setCreationKind(undefined), false);
		assert.equal(f.model.creationKind, undefined);
	}
	await f.model.send('Plan the launch');
	assert.equal(f.model.creationKind, undefined);
	assert.equal(readPendingCreationKind(f.storage, active), undefined);
	const input = JSON.stringify(f.starts[0].input);
	assert.doesNotMatch(input, /ash\.boundArtifact/);
	assert.match(input, /"type":"bound","kind":"slides","bindingId":/);
	assert.doesNotMatch(input, /edit_bound_canvas|\/artifacts\/slides/);
	assert.doesNotMatch(input, /ash\.creation\./);
});

test('An interrupted Turn followed by a managed continuation shows one restart notice without retry', () => {
	const base = snapshot('A', 2, true).thread.turns[0];
	const item = { type: 'userMessage' as const, turnId: base.turnId, itemId: 'request', text: 'Check again' };
	const entries = [{ type: 'item' as const, item, entryId: item.itemId, turnId: base.turnId, transient: false }];
	const original = { ...base, status: 'interrupted' as const, items: [item] };
	const next = { ...base, turnId: 'next', status: 'running' as const, resumedAfterRestart: true };
	for (const isAshChat of [false, true]) {
		const items = chatTranscriptListItems(entries, next.turnId, [original, next], { sessionId: 'session', threadId: 'A', isAshChat });
		assert.equal(items[1]?.text, 'Resumed after server restart.');
		assert.equal(items[1]?.action, undefined);
	}
});

test('An interrupted Chat retains the successful tool and offers a guarded retry only for the last turn', async () => {
	const value = snapshot('A', 2, true);
	const turnId = 'turn-A';
	const call = { type: 'toolCall' as const, turnId, itemId: 'call', toolCallId: 'x', name: 'read_file', argumentsJson: '{}' };
	const result = { type: 'toolResult' as const, turnId, itemId: 'result', toolCallId: 'x', text: 'ok', isError: false };
	const items = [call, result];
	const f = fixture('Cowork', async () => ({
		...value, updates: [],
		thread: { ...value.thread, turns: [{ ...value.thread.turns[0], items, status: 'interrupted' }] },
		transcript: { ...value.transcript, entries: items.map(item => ({ type: 'item', item, entryId: item.itemId, turnId, transient: false })) },
	}));
	using resources = f.resources;
	await f.model.initialize();
	assert.deepEqual(f.model.items.map(row => row.type), ['toolCall', 'turnInterrupted']);
	assert.equal(f.model.items[0].toolInvocation?.result?.text, 'ok');
	assert.equal(f.model.items[1].action?.type, 'retry');
	await assert.rejects(f.model.retryFailedTurn('older-turn'));
	await f.model.retryFailedTurn(turnId);
	assert.equal(f.starts.length, 1);
});

test('external documents scope the submitted tools without sharing a local binding or naming a specific app', async () => {
	const f = fixture('Cowork'); using resources = f.resources;
	await f.model.initialize();
	const resource = URI.from({ scheme: EXTERNAL_DOCUMENT_SCHEME, path: '/private-binding' });
	await saveArtifactSessionBinding(f.storage, {
		resource, kind: 'docs', sessionId: f.session.sessionId, threadId: 'A',
		bindingId: 'external-binding'
	});
	await f.model.send('Read this document');
	const input = JSON.stringify(f.starts[0].input);
	assert.doesNotMatch(input, /ash\.boundArtifact/);
	assert.doesNotMatch(input, /confirmed external document/);
	assert.deepEqual(f.starts[0].input[0], { type: 'toolSelection', disabled: [], artifact: { type: 'external', bindingId: 'external-binding' } });
	assert.doesNotMatch(input, /mcp_ash_word/);
	assert.doesNotMatch(input, /read_bound_artifact|edit_bound_document|private-binding|Microsoft Word|edit_bound_sheet|edit_bound_canvas/);
});

test('Data creation loads the enabled built-in dashboard skill and restricts access to Data tools', async () => {
	const f = creationDraftFixture('data'); using resources = f.resources;
	const id = { name: 'ash-data-dashboard', source: 'builtin:skill-source:ash-release' };
	const digest = 'a'.repeat(64);
	const guide = { name: id.name, description: 'Data dashboard', enabled: true, compatible: true };
	f.prompts.findAgentSkills = async () => [
		{ ...guide, id: { ...id, source: 'user' }, sourceKind: 'user', uri: URI.parse('private://skill/user'), contentDigest: 'b'.repeat(64) },
		{ ...guide, id, sourceKind: 'builtIn', uri: URI.parse('private://skill/builtin'), metadata: { 'composer-visibility': 'hidden' }, contentDigest: digest },
	];
	await f.model.initialize();
	await f.model.send('分析每月收入');
	assert.deepEqual(f.starts[0].input[0], { type: 'skill', skill: { id, version: { type: 'pinnedDigest', digest } } });
	assert.deepEqual(f.starts[0].input[1], { type: 'toolSelection', artifact: { type: 'create', kind: 'data' }, disabled: [] });
});

test('Slides binds an existing standalone deck on first send and rolls back a rejected turn', async () => {
	const id = '79130868-0c5b-4932-bb56-08c70ed99437';
	const f = creationDraftFixture('slides', id); using resources = f.resources;
	await f.model.initialize();
	const binding = () => getActiveArtifactBinding(f.storage, f.session.sessionId, 'A');
	assert.equal(binding(), undefined);
	const start = f.turnApi.start;
	f.turnApi.start = async () => { throw new Error('Request failed'); };
	await assert.rejects(f.model.send('Edit this slide'), /Request failed/);
	assert.equal(binding(), undefined);
	f.turnApi.start = start;
	await f.model.send('Edit this slide');
	assert.equal(binding()?.resource.toString(), 'ash-artifacts:/slides/' + id);
	assert.deepEqual(f.starts[0].input[0], { type: 'toolSelection', artifact: { type: 'bound', kind: 'slides', bindingId: binding()!.bindingId, origin: 'chat' }, disabled: [] });
});

test('Design system authoring pins the bundled skill and respects disabled or explicitly selected skills', async () => {
	const id = { name: 'ash-design-systems', source: 'builtin:skill-source:ash-release' };
	const digest = 'c'.repeat(64);
	for (const state of ['enabled', 'disabled', 'explicit'] as const) {
		const f = creationDraftFixture('design'); using resources = f.resources;
		const custom = { id: { name: id.name, source: 'user' }, version: { type: 'pinnedDigest' as const, digest: 'b'.repeat(64) } };
		const guide = { name: id.name, description: 'Design systems', enabled: true, compatible: true };
		f.prompts.findAgentSkills = async () => [
			{ ...guide, id: custom.id, sourceKind: 'user', uri: URI.parse('private://skill/user'), contentDigest: custom.version.digest },
			{ ...guide, id, enabled: state !== 'disabled', sourceKind: 'builtIn', uri: URI.parse('private://skill/builtin'), metadata: { 'composer-visibility': 'hidden' }, contentDigest: digest },
		];
		await f.model.initialize();
		await f.model.send('Extract the project theme', state === 'explicit' ? [custom] : undefined);
		const actual = f.starts[0].input.filter(item => item.type === 'skill');
		assert.deepEqual(actual, state === 'disabled' ? [] : [{ type: 'skill', skill: state === 'explicit' ? custom : { id, version: { type: 'pinnedDigest', digest } } }]);
	}
});

for (const kind of ['design', 'slides'] as const) {
	test('Design system selection sends only the captured grant for ' + kind + ' and preserves the explicit choice', async () => {
		const { IDesignSystemContextService } = await import('../../contrib/designSystem/common/designSystem.js');
		const { DesignSystemContextService } = await import('../../contrib/designSystem/browser/designSystemContext.js');
		const { compileDesignSystem } = await import('../../contrib/designSystem/browser/designSystemService.js');
		const f = creationDraftFixture(kind); using resources = f.resources;
		f.model.dispose();
		using services = new InstantiationService();
		const system = await compileDesignSystem({ name: 'Private identity', tokens: { version: 1, color: { tokens: [{ name: 'signal', value: '#005500' }] } } });
		const entry = { systems: [system], defaultId: system.library.id };
		using context = new DesignSystemContextService({
			_serviceBrand: undefined,
			catalog: observableValue('systems', entry), load: async () => entry,
		}, f.storage);
		services.registerInstance(IDesignSystemContextService, context);
		const target = { kind, draftId: f.draft.untitledSessionId };
		context.select(target, [system.library.id]);
		using model = new AshChatModel({ kind: 'untitled', session: f.draft }, 'compact',
			f.sessions, f.chat, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, f.contextKeys, undefined, services);
		await model.initialize();
		const sending = model.send('Prepare a proposal');
		context.select(target, []);
		await sending;
		const selection = f.starts[0].input[0];
		assert.ok(selection.type === 'toolSelection' && selection.artifact?.type === 'create' && selection.artifact.designSystemGrant);
		const active = { sessionId: f.session.sessionId, threadId: 'A', kind };
		assert.deepEqual(context.choice(active), [system.library.id]);
		assert.doesNotMatch(JSON.stringify(f.starts[0].input), /Private identity|005500|signal|ash-design-system/u);
		assert.deepEqual(context.resolve({ ...active, turnId: 'first', artifact: selection.artifact }), [system.library]);
		context.select(active, []);
		assert.equal(await context.capture(active)(active.sessionId, active.threadId), undefined);
		context.select(active, undefined);
		assert.ok(await context.capture(active)(active.sessionId, active.threadId));
	});

	test('Design system chat uses the existing ' + kind + ' working copy on first send', async () => {
		await import('../../contrib/canvasEditor/browser/agent/canvasDrafts.js');
		const { ICanvasWorkingCopyService } = await import('../../contrib/canvasEditor/browser/workingCopy/canvasWorkingCopyService.js');
		const f = creationDraftFixture(kind); using resources = f.resources;
		f.model.dispose();
		using services = new InstantiationService();
		const id = '79130868-0c5b-4932-bb56-08c70ed99437';
		const resource = URI.parse('ash-artifacts:/' + kind + '/' + id);
		const canvas = { id, resource, kind, name: 'Selected', hasContent: true };
		const artifacts = observableValue('canvases', new Map<string, typeof canvas>());
		services.registerInstance(ICanvasWorkingCopyService, {
			artifacts, resolveArtifact: async () => { artifacts.set(new Map([[id, canvas]])); return canvas; },
		} as unknown as import('../../contrib/canvasEditor/browser/workingCopy/canvasWorkingCopyService.js').ICanvasWorkingCopyService);
		const draft = { ...f.draft, creationDocumentId: id };
		using model = new AshChatModel({ kind: 'untitled', session: draft }, 'session',
			f.sessions, f.chat, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, f.contextKeys, undefined, services);
		await model.initialize();
		await model.send('Use the enabled systems');
		const binding = getActiveArtifactBinding(f.storage, f.session.sessionId, 'A');
		assert.equal(binding?.resource.toString(), resource.toString());
		assert.deepEqual(f.starts[0].input[0], { type: 'toolSelection', artifact: { type: 'bound', kind, bindingId: binding!.bindingId, origin: 'chat' }, disabled: [] });
	});
}

test('Draft targets reject a restored document of another kind without exposing its URI', async () => {
	await import('../../contrib/canvasEditor/browser/agent/canvasDrafts.js');
	const { draftChatTarget } = await import('../../contrib/artifact/common/artifactDraftService.js');
	const { ICanvasWorkingCopyService } = await import('../../contrib/canvasEditor/browser/workingCopy/canvasWorkingCopyService.js');
	using services = new InstantiationService();
	const id = '79130868-0c5b-4932-bb56-08c70ed99437';
	const resource = URI.parse('ash-artifacts:/slides/' + id);
	const canvas = { id, resource, kind: 'slides', name: 'Slides', hasContent: true };
	services.registerInstance(ICanvasWorkingCopyService, {
		artifacts: observableValue('canvases', new Map([[id, canvas]])), resolveArtifact: async () => canvas,
	} as unknown as import('../../contrib/canvasEditor/browser/workingCopy/canvasWorkingCopyService.js').ICanvasWorkingCopyService);
	const target = draftChatTarget(services, 'design', id);
	assert.ok(target && 'ready' in target);
	await assert.rejects(target.ready, /unavailable/);
	assert.deepEqual(draftChatTarget(services, 'slides', id), { resource });
	assert.equal(draftChatTarget(services, 'motion', id), undefined);
});

test('Motion waits for the restored film before choosing a first-turn tool', async () => {
	const f = creationDraftFixture('motion'); using resources = f.resources;
	await f.model.initialize();
	const loaded = new DeferredPromise<void>();
	f.model.template = { instruction: 'New project', resource: undefined, ready: loaded.p };
	const send = f.model.send('Change the chart');
	await turnTask();
	assert.equal(f.starts.length, 0);
	const resource = URI.parse('ash-artifacts:/motion/79130868-0c5b-4932-bb56-08c70ed99437');
	f.model.template = { instruction: 'Edit this film', resource };
	await loaded.complete();
	await send;
	const binding = getActiveArtifactBinding(f.storage, f.session.sessionId, 'A');
	assert.equal(binding?.resource.toString(), resource.toString());
	assert.deepEqual(f.starts[0].input[0], { type: 'toolSelection', artifact: { type: 'bound', kind: 'motion', bindingId: binding!.bindingId, origin: 'chat' }, disabled: [] });
});

for (const background of [false, true]) {
	test(`Motion ${background ? 'background' : 'foreground'} first send keeps the captured template and rolls back a rejected binding`, async () => {
		const f = creationDraftFixture('motion'); using resources = f.resources;
		await f.model.initialize();
		const resource = URI.parse('ash-artifacts:/motion/city');
		const instruction = 'Motion preferences: 16:9, 15 seconds.';
		const binding = () => getActiveArtifactBinding(f.storage, f.session.sessionId, 'A');
		const send = () => background ? f.model.sendInBackground('Update Q3', undefined, []) : f.model.send('Update Q3');
		let reject = true;
		f.turnApi.start = async input => {
			assert.equal(binding()?.resource.toString(), resource.toString());
			if (reject) throw new Error('First send failed');
			f.starts.push(input);
			return { turnId: 'accepted', sequence: 2 };
		};
		f.model.template = { instruction, resource };
		await assert.rejects(send(), /First send failed/);
		assert.equal(binding(), undefined);
		reject = false;
		const accepted = send();
		f.model.template = { instruction: 'Different draft', resource: URI.parse('ash-artifacts:/motion/other') };
		await accepted;
		assert.equal(binding()?.resource.toString(), resource.toString());
		assert.deepEqual(f.starts[0].input, [
			{ type: 'toolSelection', artifact: { type: 'bound', kind: 'motion', bindingId: binding()!.bindingId, origin: 'chat' }, disabled: [] },
			{ type: 'context', name: 'ash.creation.motion', content: instruction }, { type: 'text', text: 'Update Q3' },
		]);
	});

	test(`Chat Docs ${background ? 'background' : 'foreground'} first send puts creation intent in the actual request`, async () => {
		const f = creationDraftFixture(); using resources = f.resources;
		await f.model.initialize();
		const context = { name: 'Source', content: 'Captured source' };
		if (background) await f.model.sendInBackground('Write a guide', undefined, [context]);
		else await f.model.send('Write a guide', undefined, [context]);
		assert.deepEqual(f.starts[0].input, [
			{ type: 'toolSelection', artifact: { type: 'create', kind: 'docs' }, disabled: [] },
			{ type: 'context', ...context }, { type: 'text', text: 'Write a guide' },
		]);
		assert.equal(f.backgroundSends, background ? 1 : 0);
		assert.equal(f.model.untitledSessionId, background ? f.draft.untitledSessionId : undefined);
	});

	test(`Chat Docs ${background ? 'background' : 'foreground'} failed first send retains creation intent for retry`, async () => {
		const f = creationDraftFixture(); using resources = f.resources;
		await f.model.initialize();
		let fail = true;
		f.turnApi.start = async input => { f.starts.push(input); if (fail) throw new Error('First send failed'); return { turnId: 'accepted', sequence: 2 }; };
		const send = () => background ? f.model.sendInBackground('Write a guide', undefined, []) : f.model.send('Write a guide');
		await assert.rejects(send(), /First send failed/);
		assert.equal(f.sessions.untitledSessions[0]?.untitledSessionId, f.draft.untitledSessionId);
		assert.equal(f.model.untitledSessionId, f.draft.untitledSessionId);
		assert.equal(f.sessions.getSessionReplacement(f.draft.untitledSessionId), undefined);
		fail = false;
		await send();
		assert.equal(f.starts.length, 2);
		for (const request of f.starts) assert.deepEqual(request.input[0], { type: 'toolSelection', artifact: { type: 'create', kind: 'docs' }, disabled: [] });
	});
}

test('Chat Docs materialization failure keeps the draft selection for a subsequent first send', async () => {
	const f = creationDraftFixture(); using resources = f.resources;
	await f.model.initialize();
	const materialize = f.sessions.materializeUntitledSession;
	f.sessions.materializeUntitledSession = async () => { throw new Error('Cannot create session'); };
	await assert.rejects(f.model.send('Write a guide'), /Cannot create session/);
	assert.equal(f.model.creationKind, 'docs');
	assert.equal(f.starts.length, 0);
	f.sessions.materializeUntitledSession = materialize;
	await f.model.send('Write a guide');
	assert.deepEqual(f.starts[0].input[0], { type: 'toolSelection', artifact: { type: 'create', kind: 'docs' }, disabled: [] });
});

test('Chat Docs keeps its creation intent through clarification and reconnect until removed', async () => {
	const f = creationDraftFixture(); using resources = f.resources;
	await f.model.initialize();
	await f.model.prepareConversation();
	assert.equal(f.sessions.untitledSessions.length, 0);
	await f.model.send('Create this document');
	const docs = { type: 'toolSelection', artifact: { type: 'create', kind: 'docs' }, disabled: [] };
	assert.deepEqual(f.starts[0].input[0], docs);
	const accepted = messageHistory('A', 4, 'What should the document cover?');
	f.threadApi.read = async () => accepted;
	f.threadApi.subscribe = async () => ({ ...accepted, updates: [] });
	f.reconnect();
	await waitFor(() => f.model.thread?.sequence === 4);
	await f.model.send('Docs');
	assert.deepEqual(f.starts[1].input[0], docs);
	assert.equal(f.model.setCreationKind(undefined), true);
	await f.model.send('Continue without Docs');
	assert.deepEqual(f.starts[2].input, [{ type: 'text', text: 'Continue without Docs' }]);
});

test('Changing Sheet to Slides during a failed first send affects only the retry after reopening', async () => {
	const f = creationDraftFixture('sheet');
	using resources = f.resources;
	await f.model.initialize();
	const entered = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	const materialize = f.sessions.materializeUntitledSession;
	f.sessions.materializeUntitledSession = async id => {
		void entered.complete();
		await release.p;
		return materialize(id);
	};
	const start = f.turnApi.start;
	f.turnApi.start = async input => {
		await start(input);
		throw new Error('First send failed');
	};
	const rejected = assert.rejects(f.model.send('Create this'), /First send failed/);
	await entered.p;
	assert.equal(f.model.setCreationKind('slides'), true);
	await release.complete();
	await rejected;
	assert.deepEqual(f.starts[0].input[0], { type: 'toolSelection', artifact: { type: 'create', kind: 'sheet' }, disabled: [] });

	f.model.dispose();
	const reopened = f.open({ kind: 'untitled', session: f.sessions.untitledSessions[0]! });
	await reopened.initialize();
	assert.equal(reopened.creationKind, 'slides');
	f.turnApi.start = async input => {
		const accepted = await start(input);
		f.threadApi.read = async () => messageHistory('A', 3, 'Created');
		return accepted;
	};
	await reopened.send('Retry this');
	assert.deepEqual(f.starts[1].input[0], { type: 'toolSelection', artifact: { type: 'create', kind: 'slides' }, disabled: [] });
	assert.equal(reopened.creationKind, 'slides');
	await reopened.send('Follow up');
	assert.deepEqual(f.starts[2].input[0], { type: 'toolSelection', artifact: { type: 'create', kind: 'slides' }, disabled: [] });
});

test('Navigation during Sheet materialization retires the send without lending its intent to another Thread', async () => {
	const f = creationDraftFixture('sheet');
	using resources = f.resources;
	await f.model.initialize();
	const entered = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	const materialize = f.sessions.materializeUntitledSession;
	f.sessions.materializeUntitledSession = async id => {
		void entered.complete();
		await release.p;
		return materialize(id);
	};
	const rejected = assert.rejects(f.model.send('Create a budget'), isCancellationError);
	await entered.p;
	f.model.retarget({ kind: 'session', active: { session: f.session, threadId: 'B' } });
	await release.complete();
	await rejected;
	assert.equal(f.starts.length, 0);
	assert.equal(f.model.creationKind, undefined);
	await f.model.send('Unrelated message');
	assert.deepEqual(f.starts[0].input, [{ type: 'text', text: 'Unrelated message' }]);

	await f.model.selectThread({ session: f.session, threadId: 'A' });
	assert.equal(f.sessions.untitledSessions[0]?.creationKind, 'sheet');
	assert.equal(f.model.creationKind, undefined);
	await f.model.send('Continue without a type');
	assert.deepEqual(f.starts[1].input, [{ type: 'text', text: 'Continue without a type' }]);
});

test('Navigation keeps the pending Slides choice on the originating thread', async () => {
	const f = creationDraftFixture('slides');
	using resources = f.resources;
	await f.model.initialize();
	const entered = new DeferredPromise<void>();
	const release = new DeferredPromise<void>();
	const start = f.turnApi.start;
	f.turnApi.start = async input => {
		void entered.complete();
		await release.p;
		return start(input);
	};
	const sending = f.model.send('Create a presentation');
	await entered.p;
	const active = { session: f.session, threadId: 'A' };
	try {
		assert.equal(f.sessions.untitledSessions[0]?.creationKind, 'slides');
		assert.equal(readPendingCreationKind(f.storage, active), 'slides');
		f.model.retarget({ kind: 'session', active: { session: f.session, threadId: 'B' } });
	} finally {
		await release.complete();
		await sending;
	}
	assert.equal(readPendingCreationKind(f.storage, active), 'slides');
	assert.equal(f.sessions.untitledSessions.length, 0);
});

for (const kind of ['chat', 'code'] as const) {
	test(`${kind} publishes only after first request acceptance and retains a cancelled draft`, async () => {
		const f = creationDraftFixture();
		using resources = f.resources;
		IsSessionsWindowContext.bindTo(f.contextKeys).set(true);
		f.model.dispose();
		const selection = { kind: 'untitled' as const, session: { ...f.draft, kind, workspace: { type: 'local' as const, root: '/workspace' } } };
		const model = kind === 'chat' ? f.open(selection)
			: resources.add(new ChatWidgetModel({ selection }, f.chat, f.sessions, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, f.contextKeys));
		const materialize = f.sessions.materializeUntitledSession;
		const preparing = new DeferredPromise<void>();
		const prepared = new DeferredPromise<void>();
		f.sessions.materializeUntitledSession = async (id, signal, options) => {
			assert.equal(options?.deferCatalog, true);
			void preparing.complete();
			await prepared.p;
			return materialize(id, signal, options);
		};
		await model.initialize();
		const cancelled = assert.rejects(model.send('Keep this draft'), isCancellationError);
		await preparing.p;
		await model.interrupt();
		await prepared.complete();
		await cancelled;
		assert.equal(f.starts.length, 0);
		assert.equal(model.untitledSessionId, f.draft.untitledSessionId);
		assert.equal(f.sessions.getSessionReplacement(f.draft.untitledSessionId), undefined);

		const accepting = new DeferredPromise<void>();
		const accept = new DeferredPromise<void>();
		const start = f.turnApi.start;
		f.turnApi.start = async options => {
			void accepting.complete();
			await accept.p;
			return start(options);
		};
		const sending = model.send('Keep this draft');
		await accepting.p;
		assert.equal(model.untitledSessionId, f.draft.untitledSessionId);
		assert.equal(f.sessions.getSessionReplacement(f.draft.untitledSessionId), undefined);
		await accept.complete();
		await sending;
		assert.equal(model.sessionId, f.session.sessionId);
		assert.equal(f.sessions.untitledSessions.length, 0);
		assert.equal(f.starts.length, 1);
	});
}

for (const mode of ['Code', 'Cowork'] as const) test(`${mode} keeps the transcript unchanged when a private session joins a project or loses its folder`, async () => {
	const directory = { type: 'local' as const, root: '/managed/private' };
	const f = fixture(mode, async threadId => {
		const { thread, transcript } = messageHistory(threadId, 3, 'Original reply');
		return { thread: { ...thread, turns: thread.turns.map(turn => ({ ...turn, directory })) }, transcript, directory, updates: [] };
	});
	using resources = f.resources;
	await f.model.initialize();
	const privateSession = copySession(f.session, { workspace: null, privateWorkspace: { authorityId: 'local', root: directory.root } });
	await f.model.selectThread({ session: privateSession, threadId: 'A' });
	const messages = () => f.model.items.map(item => item.text);
	assert.deepEqual(messages(), ['Original reply']);

	const project = copySession(f.session, {
		workspace: { authorityId: 'local', root: '/project' },
		chats: [{ threadId: 'A', origin: { type: 'root' }, status: 'active', workspace: { authorityId: 'local', root: '/managed/session-directories/project/dir' } }],
	});
	await f.model.selectThread({ session: project, threadId: 'A' });
	assert.deepEqual(messages(), ['Original reply']);
	await f.model.selectThread({ session: copySession(f.session, { workspace: null }), threadId: 'A' });
	assert.deepEqual(messages(), ['Original reply']);
});

test('A nested fork keeps only the original replies across workspace changes', async () => {
	const parent = { type: 'local' as const, root: '/managed/parent' };
	const branch = { type: 'local' as const, root: '/managed/branch' };
	const origin = { type: 'fork' as const, parentThreadId: 'B', parentSequence: 3 };
	const first = { type: 'agentMessage' as const, itemId: 'first-reply', turnId: 'first', text: 'Original reply' };
	const f = fixture('Cowork', async threadId => {
		if (threadId === 'A') return { ...snapshot(threadId), updates: [] };
		const { thread, transcript } = messageHistory(threadId, 3, 'Branch reply');
		return {
			directory: { type: 'local', root: '/managed/nested' },
			thread: {
				...thread, origin, turns: [
					{ ...thread.turns[0], turnId: first.turnId, directory: parent, items: [first] },
					{ ...thread.turns[0], directory: branch },
				],
			},
			transcript: {
				...transcript, entries: [
					{ type: 'item', turnId: first.turnId, entryId: first.itemId, transient: false, item: first },
					...transcript.entries,
				]
			},
			updates: [],
		};
	});
	using resources = f.resources;
	await f.model.initialize();
	const session = copySession(f.session, {
		chats: [
			{ threadId: 'A', origin: { type: 'root' }, status: 'active' },
			{ threadId: 'B', origin: { type: 'fork', parentThreadId: 'A', parentSequence: 2 }, status: 'active', workspace: { authorityId: 'local', root: branch.root } },
			{ threadId: 'C', origin, status: 'active' },
		]
	});
	await f.model.selectThread({ session, threadId: 'C' });
	const messages = () => f.model.items.map(item => item.text);
	assert.deepEqual(messages(), ['Original reply', 'Branch reply']);
	await f.model.selectThread({ session: copySession(session, { workspace: { authorityId: 'local', root: '/new' } }), threadId: 'C' });
	assert.deepEqual(messages(), ['Original reply', 'Branch reply']);
});

test('Chat keeps the original artifact without inserting folder changes between historical turns', async () => {
	const value = creationHistory();
	const first = { type: 'agentMessage' as const, itemId: 'first-reply', turnId: 'first', text: 'Before binding' };
	const f = fixture('Cowork', async threadId => ({
		thread: {
			...value.thread, threadId, turns: [
				{ ...value.thread.turns[0], turnId: first.turnId, items: [first] },
				{ ...value.thread.turns[0], directory: { type: 'local', root: '/old' } },
			]
		},
		transcript: {
			...value.transcript, threadId, entries: [
				{ type: 'item', turnId: first.turnId, entryId: first.itemId, transient: false, item: first },
				...value.transcript.entries,
			]
		}, updates: [],
	})); using resources = f.resources;
	await f.model.initialize();
	const uri = 'file:///old/plan.md';
	f.artifacts.set([{ id: 'plan', itemId: 'document', chat: 'A', type: SessionArtifactType.File, label: 'Plan', isArtifact: true, uri }]);
	const session = f.session;
	await f.model.selectThread({ session, threadId: 'A' });
	const types = () => f.model.items.map(item => item.type);
	assert.deepEqual(types(), ['agentMessage', 'agentMessage']);
	await f.model.selectThread({ session: copySession(session, { workspace: null }), threadId: 'A' });
	assert.deepEqual(types(), ['agentMessage', 'agentMessage']);
	assert.equal(f.model.items.find(item => item.files)?.files?.[0].resource, uri);
	await f.model.selectThread({ session: copySession(session, { workspace: { authorityId: 'local', root: '/old' } }), threadId: 'A' });
	assert.deepEqual(types(), ['agentMessage', 'agentMessage']);
});

test('Continuing Chat in Code keeps the same published file and its original thread', async () => {
	const f = fixture('Cowork', async threadId => ({ ...messageHistory(threadId, 3, 'Report'), updates: [] }));
	using resources = f.resources;
	const file: ISessionArtifact = {
		id: 'report', itemId: 'shared-id', chat: 'A', type: SessionArtifactType.File,
		label: 'Report', isArtifact: true, uri: 'file:///workspace/report.md',
	};
	f.artifacts.set([file]);
	await f.model.initialize();
	const expected = [{ resource: file.uri, label: file.label }];
	assert.deepEqual(f.model.items.flatMap(item => item.files ?? []), expected);

	f.contextKeys.setContext(AgentWindowModeContext.key, 'code');
	const active = { session: f.session, threadId: 'A' };
	using code = new ChatWidgetModel({ selection: { kind: 'session', active } }, f.chat, f.sessions, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, f.contextKeys);
	await code.initialize();
	assert.deepEqual(code.items.flatMap(item => item.files ?? []), expected);
	await code.selectThread({ session: f.session, threadId: 'B' });
	assert.deepEqual(code.items.flatMap(item => item.files ?? []), []);
	assert.deepEqual(f.artifacts.get(), [file]);
});

for (const mode of ['Code', 'Cowork'] as const) test(`${mode} observes multiple published files for one response`, async () => {
	const value = creationHistory('completed', 'docs', [
		{ type: 'agentMessage', itemId: 'document', turnId: 'shared-turn', text: 'Initial files', phase: 'commentary' },
		{ type: 'agentMessage', itemId: 'updated', turnId: 'shared-turn', text: 'Updated file', phase: 'final_answer' },
	]);
	const f = fixture(mode, async threadId => ({
		thread: { ...value.thread, threadId },
		transcript: { ...value.transcript, threadId },
		updates: [],
	})); using resources = f.resources;
	IsSessionsWindowContext.bindTo(f.contextKeys).set(true);
	await f.model.initialize();
	const session = f.session;
	await f.model.selectThread({ session, threadId: 'A' });
	assert.equal(f.model.items.some(item => item.files?.length), false);
	const file: ISessionArtifact = {
		id: 'plan', itemId: 'document', chat: 'A',
		type: SessionArtifactType.File, label: 'Document', isArtifact: true, uri: 'file:///documents/plan.md',
	};
	f.artifacts.set([
		{ ...file, isArtifact: false },
		{ ...file, type: SessionArtifactType.Resource },
		{ ...file, chat: 'B' },
	]);
	assert.equal(f.model.items.some(item => item.files?.length), false, 'References and other chats cannot become reply documents');
	let notifications = 0;
	using changed = f.model.onDidChange(() => notifications++);
	const script = { ...file, id: 'script', chat: undefined, label: 'Script', uri: 'file:///workspace/run.ts' };
	const outputs = [{ ...file, isArtifact: false }, file, script, { ...script, id: 'duplicate' }, { ...script, id: 'updated', itemId: 'updated' }];
	f.artifacts.set(outputs);
	assert.equal(notifications, 1, 'Publication invalidates the retained transcript');
	assert.deepEqual(getChatSessionArtifacts(session, 'A'), [file, script]);
	const cards = f.model.items.filter(item => item.files?.length);
	assert.equal(cards.length, 2);
	assert.deepEqual(cards.filter(item => !item.isResponseProgress).map(item => item.feedbackSource?.itemId), ['updated']);
	assert.deepEqual(cards[1].files, [{ resource: script.uri, label: script.label }]);
	const card = cards[0];
	assert.equal(card.feedbackSource?.itemId, 'document');
	assert.deepEqual(card.files, [{ resource: file.uri, label: file.label }, { resource: script.uri, label: script.label }]);
	f.reconnect();
	await f.model.pendingHistoryBinding;
	assert.deepEqual(f.artifacts.get(), outputs, 'History replay does not replace provider-owned artifacts');
	await f.model.selectThread({ session, threadId: 'B' });
	assert.equal(f.model.items.some(item => item.files?.length), false, 'A sibling conversation does not inherit the file');
});

test('Chat releases artifact observations when its session snapshot is replaced and when disposed', async () => {
	const f = fixture('Cowork'); using resources = f.resources;
	await f.model.initialize();
	using changed = new Emitter<void>();
	let listeners = 0;
	const artifacts = observableFromEvent<readonly ISessionArtifact[]>('replacement artifacts', listener => {
		listeners++;
		const subscription = changed.event(listener);
		return toDisposable(() => { listeners--; subscription.dispose(); });
	}, () => []);
	await f.model.selectThread({ session: copySession(f.session, { artifacts }), threadId: 'A' });
	assert.equal(listeners, 1);
	let notifications = 0;
	using observer = f.model.onDidChange(() => notifications++);
	f.artifacts.set([]);
	assert.equal(notifications, 0, 'The previous snapshot no longer invalidates Chat');
	changed.fire();
	assert.equal(notifications, 1);
	await f.model.selectThread({ session: f.session, threadId: 'A' });
	assert.equal(listeners, 0);
	await f.model.selectThread({ session: copySession(f.session, { artifacts }), threadId: 'A' });
	assert.equal(listeners, 1);
	f.model.dispose();
	assert.equal(listeners, 0);
});

for (const kind of ['Code', 'Cowork'] as const) {
	test(`${kind === 'Code' ? 'Code' : 'Native Chat'} restores Auto from the accepted Turn and sends it on the next request`, async () => {
		const value = messageHistory('A', 3, 'First response');
		const turn = value.thread.turns[0]!;
		const restored: ThreadSubscription = {
			...value,
			thread: {
				...value.thread,
				turns: [
					{ ...turn, model: { provider: 'provider', model: 'routed' }, modelRouting: 'selected' },
					{ ...turn, turnId: 'shell-turn', kind: 'shell', items: [] },
				],
			},
			updates: [],
		};
		const f = fixture(kind, async () => restored);
		using resources = f.resources;
		f.threadApi.read = async () => restored;
		await f.model.initialize();
		assert.equal(f.model.inputState.isAutomaticModel, true);
		await f.model.send('Continue');
		assert.equal(f.starts[0]?.modelRouting, 'auto');
		assert.equal(f.starts[0]?.model, undefined);
	});
}

test('Code reconnect restores recap presence for open surfaces', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	const model = f.model;
	assert.ok(model instanceof ChatWidgetModel);
	const reports: { sessionId: string; threadId: string; surface: string; focused: boolean | null; }[] = [];
	f.threadApi.setRecapPresence = async ({ sessionId, threadId, surface, focused }) => {
		reports.push({ sessionId, threadId, surface, focused });
	};
	await model.initialize();
	await model.reportRecapPresence('session', 'A', 'main', true);
	await model.reportRecapPresence('session', 'A', 'auxiliary', false);
	await model.reportRecapPresence('session', 'A', 'auxiliary', null);
	reports.length = 0;
	f.reconnect();
	await waitFor(() => reports.length > 0);
	assert.deepEqual(reports, [{ sessionId: 'session', threadId: 'A', surface: 'main', focused: true }]);
});

for (const kind of ['Code', 'Cowork'] as const) {
	test(`${kind} renders backend queue revisions and a redo checkpoint independently of committed rows`, async () => {
		const f = fixture(kind); using resources = f.resources;
		const base = { sessionId: 'session', threadId: 'A', revision: 5, execution: 'agent', text: 'Queued input', contextCount: 2 } as const;
		const messages: QueuedMessage[] = [
			{ ...base, commandId: 'first', status: 'pending' },
			{ ...base, commandId: 'delivering', status: 'delivering' },
			{ ...base, commandId: 'rejected', status: 'rejected', error: 'Rejected input' },
			{ ...base, commandId: 'started', status: 'started' },
		];
		f.turnApi.listQueued = async () => ({ messages });
		f.threadApi.readHistoryState = async () => ({ sequence: 1, canUndo: false, canRedo: true });
		await f.model.initialize();
		await waitFor(() => f.model.items.length === 3);
		assert.deepEqual(f.model.items.map(item => item.type), ['historyRedo', 'queuedMessage', 'queuedMessage']);
		assert.deepEqual(f.model.items[0]?.historyRedoTarget, { sessionId: 'session', threadId: 'A', expectedSequence: 1 });
		assert.deepEqual(f.model.items.slice(1).map(item => item.queueTarget), ['first', 'rejected'].map(commandId => ({
			sessionId: 'session', threadId: 'A', commandId, expectedRevision: 5,
		})));
		assert.equal(f.model.inputState.queuedMessages, 2);
		assert.deepEqual(f.model.inputState.pendingRequests?.map(message => message.commandId), ['first', 'delivering', 'rejected']);
		f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: 2, update: { type: 'committed', event: { type: 'turnAccepted' } } });
		assert.equal(f.model.items.some(item => item.type === 'historyRedo'), false);
	});

	for (const route of ['start', 'queue', 'steer'] as const) {
		test(`${kind} ${route} interleaves text and typed snapshots in composer order`, async () => {
			const f = fixture(kind, undefined, route !== 'start');
			using resources = f.resources;
			await f.model.initialize();
			const text = (route === 'queue' ? '/plan ' : '') + ' \nBefore🙂 log.txt\nBetween image.png\nAfter log.txt\nDone  \n';
			const first = text.indexOf('log.txt');
			const image = text.indexOf('image.png');
			const last = text.lastIndexOf('log.txt');
			const contexts = [
				{ name: 'clip.wav', content: 'data:audio/wav;base64,captured', kind: 'audio' as const },
				{ name: 'log.txt', content: 'Second captured version', reference: { start: last, end: last + 7 } },
				{ name: 'image.png', content: 'data:image/png;base64,captured', kind: 'image' as const, reference: { start: image, end: image + 9 } },
				{ name: 'log.txt', content: 'First captured version', reference: { start: first, end: first + 7 } },
			];
			await f.model.send(text, undefined, contexts);
			const requests = route === 'start' ? f.starts : route === 'queue' ? f.queues : f.steers;
			assert.equal(requests.length, 1);
			assert.deepEqual(requests[0].input, [
				{ type: 'audio', url: 'data:audio/wav;base64,captured' },
				{ type: 'text', text: route === 'queue' ? '/plan  \nBefore🙂 ' : ' \nBefore🙂 ' },
				{ type: 'context', name: 'log.txt', content: 'First captured version' },
				{ type: 'text', text: '\nBetween ' },
				{ type: 'image', url: 'data:image/png;base64,captured' },
				{ type: 'text', text: '\nAfter ' },
				{ type: 'context', name: 'log.txt', content: 'Second captured version' },
				{ type: 'text', text: '\nDone  \n' },
			]);
		});
	}
}

test('resolved attachments carry positions without mutating shared snapshots or following completion order', async () => {
	const first = new DeferredPromise<{ name: string; content: string; }>();
	const second = new DeferredPromise<{ name: string; content: string; }>();
	const attachments: ChatContextAttachment[] = [
		{ id: 'first', kind: 'file', name: 'same.txt', reference: { start: 0, end: 8 }, resolve: () => first.p },
		{ id: 'second', kind: 'file', name: 'same.txt', reference: { start: 9, end: 17 }, resolve: () => second.p },
	];
	const resolving = Promise.all(attachments.map(resolveChatContextAttachment));
	await second.complete({ name: 'same.txt', content: 'Second' });
	const snapshot = Object.freeze({ name: 'same.txt', content: 'First' });
	await first.complete(snapshot);
	assert.deepEqual(await resolving, [
		{ ...snapshot, reference: attachments[0].reference },
		{ name: 'same.txt', content: 'Second', reference: attachments[1].reference },
	]);
	assert.equal('reference' in snapshot, false);
});

for (const kind of ['Code', 'Cowork'] as const) test(`${kind} shares only the preferred name with the model regardless of welcome greetings`, async () => {
	const f = fixture(kind);
	using resources = f.resources;
	await f.model.initialize();
	await f.configuration.updateValue(ProfileConfiguration.fullName, '林青');
	await f.configuration.updateValue(ProfileConfiguration.preferredName, '  小林  ');
	await f.configuration.updateValue(ProfileConfiguration.greetByName, false);
	const text = 'How should you address me?';
	const message = { type: 'text', text };
	const profile = { type: 'context', name: 'ash.profile.preferredName', content: 'The user prefers to be addressed as "小林".' };
	await f.model.send(text);
	assert.deepEqual(f.starts[0].input, [profile, message]);
	const options = { sessionId: 'session', threadId: 'A', expectedSequence: 2, text };
	await f.chat.queueTurn(options);
	assert.deepEqual(f.queues[0].input, [profile, message]);
	await f.configuration.updateValue(ProfileConfiguration.greetByName, true);
	await f.chat.steerTurn({ ...options, turnId: 'started' });
	assert.deepEqual(f.steers[0].input, [profile, message]);
	f.turnApi.askInline = async request => {
		assert.deepEqual(request.input, [profile, message]);
		return { sessionId: request.sessionId, threadId: 'inline' };
	};
	await f.chat.askInline({ ...options, sourceTurnId: 'started' });
	await f.configuration.updateValue(ProfileConfiguration.preferredName, '  ');
	await f.chat.startTurn(options);
	assert.deepEqual(f.starts[1].input, [message]);
});

test('Retry follows the last final answer and disappears when a new turn starts or the thread is archived', () => {
	const turn = { ...snapshot('A', 1, true).thread.turns[0], status: 'completed' as const };
	const { turnId } = turn;
	const items: typeof turn.items = [
		{ type: 'userMessage', turnId, itemId: 'original', clientId: 'accepted', text: 'Question' },
		{ type: 'agentMessage', turnId, itemId: 'partial', text: 'Intermediate answer' },
		{ type: 'userMessage', turnId, itemId: 'steer', clientId: 'follow-up', text: 'Steering' },
		{ type: 'agentMessage', turnId, itemId: 'final', text: 'Final answer' },
	];
	const entries = items.map(item => ({ type: 'item' as const, item, entryId: item.itemId, turnId, transient: false }));
	const source = { sessionId: 'session', threadId: 'A', groupResponsesByTurn: true };
	const current = { ...turn, items };
	const next = { ...turn, turnId: 'next', status: 'running' as const };
	const actions = (turns: ThreadRead['thread']['turns'], archived = false) => chatTranscriptListItems(entries, turns.at(-1)?.turnId, turns, source, { archived })
		.filter(item => item.retryRequestId).map(item => [item.id, item.retryRequestId]);
	assert.deepEqual(actions([current]), [['final', 'original']]);
	assert.deepEqual(actions([current, next]), []);
	assert.deepEqual(actions([current], true), []);
});

test('Retry rechecks the latest turn and answer before replaying the original input', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	const read = snapshot('A', 8, true);
	const turn = read.thread.turns[0];
	const { turnId } = turn;
	const items: typeof turn.items = [
		{ type: 'userMessage', turnId, itemId: 'original', clientId: 'accepted', text: 'Question' },
		{ type: 'userMessage', turnId, itemId: 'steer', clientId: 'other', text: 'Steering' },
		{ type: 'agentMessage', turnId, itemId: 'answer', text: 'Final answer' },
	];
	const current = { ...turn, status: 'completed' as const, items };
	const request = { sessionId: 'session', threadId: 'A', turnId, itemId: 'original', commandId: 'retry', retryResponseId: 'answer' };
	const inputs: unknown[] = [];
	f.threadApi.rewrite = async options => {
		inputs.push(options.input);
		return { sessionId: options.sessionId, threadId: 'new' };
	};
	f.threadApi.read = async () => ({ ...read, thread: { ...read.thread, turns: [current, { ...turn, turnId: 'next' }] } });
	await assert.rejects(f.chat.rewriteRequest(request), /no longer available/);
	f.threadApi.read = async () => ({ ...read, thread: { ...read.thread, turns: [current] } });
	await assert.rejects(f.chat.rewriteRequest({ ...request, retryResponseId: 'stale' }), /no longer available/);
	assert.deepEqual(inputs, []);
	await f.chat.rewriteRequest(request);
	assert.deepEqual(inputs, [[{ type: 'text', text: 'Question' }]]);
});

test('rewriting a request replaces or removes the original preferred name without changing attachments', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	const read = snapshot('A', 8, true);
	const turn = read.thread.turns[0];
	const ids = { clientId: 'original', turnId: turn.turnId };
	const items: typeof turn.items = [
		{ ...ids, ...preferredNameInput('Old'), type: 'userContext', itemId: 'profile' },
		{ ...ids, type: 'userContext', itemId: 'note', name: 'note', content: 'Original file' },
		{ ...ids, type: 'userMessage', itemId: 'message', text: 'Original' },
	];
	f.threadApi.read = async () => ({ ...read, thread: { ...read.thread, turns: [{ ...turn, status: 'completed', items }] } });
	const inputs: unknown[] = [];
	f.threadApi.rewrite = async request => {
		inputs.push(request.input);
		return { sessionId: request.sessionId, threadId: 'edited' };
	};
	const request = { sessionId: 'session', threadId: 'A', turnId: turn.turnId, itemId: 'message', commandId: 'replay' };
	await f.configuration.updateValue(ProfileConfiguration.preferredName, 'New');
	await f.chat.rewriteRequest(request);
	await f.configuration.updateValue(ProfileConfiguration.preferredName, '');
	await f.chat.rewriteRequest({ ...request, commandId: 'edit', text: 'Edited' });
	const note = { type: 'context', name: 'note', content: 'Original file' };
	assert.deepEqual(inputs, [
		[preferredNameInput('New'), note, { type: 'text', text: 'Original' }],
		[note, { type: 'text', text: 'Edited' }],
	]);
});

test('legacy contexts retain prefix placement and adjacent inline attachments omit empty text items', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	await f.chat.startTurn({
		sessionId: 'session', threadId: 'A', expectedSequence: 1, text: 'a b ', contexts: [
			{ name: 'b', content: 'B', reference: { start: 2, end: 3 } },
			{ name: 'legacy', content: 'Without a position' },
			{ name: 'a', content: 'A', reference: { start: 0, end: 1 } },
		]
	});
	assert.deepEqual(f.starts[0].input, [
		{ type: 'context', name: 'legacy', content: 'Without a position' },
		{ type: 'context', name: 'a', content: 'A' },
		{ type: 'context', name: 'b', content: 'B' },
	]);
});

for (const kind of ['Code', 'Cowork'] as const) {
	test(`${kind} computer use limits apply to new and queued messages alongside other tool choices`, async () => {
		const f = fixture(kind);
		using resources = f.resources;
		await f.model.initialize();
		const id = 'chat.computerUse.access';
		assert.equal(f.configuration.getValue(id), 'control');
		await assert.rejects(f.configuration.updateValue(id, 'always'));
		await f.configuration.updateValue(id, 'view');
		const view = ['computer_use_act'];
		assert.deepEqual(f.model.toolScope?.disabled, view);
		await f.model.send('Inspect a window', undefined, [{ kind: 'toolSelection', name: 'Tools', content: '["canvas_list","computer_use_act"]' }]);
		assert.deepEqual(f.starts[0].input[0], { type: 'toolSelection', disabled: ['canvas_list', 'computer_use_act'] });
		await f.configuration.updateValue(id, 'off');
		const off = [...view, 'computer_use_select_window', 'computer_use_observe', 'computer_use_release'];
		assert.deepEqual(f.model.toolScope?.disabled, off);
		await f.chat.queueTurn({ sessionId: 'session', threadId: 'A', expectedSequence: 2, text: 'Next', toolScope: { allowed: ['read_file'] } });
		assert.deepEqual(f.queues[0].input[0], { type: 'toolSelection', disabled: off, allowed: ['read_file'] });
		await f.configuration.updateValue(id, 'control');
		assert.deepEqual(f.model.toolScope?.disabled, undefined);
	});
}

test('Deep search is scoped to a native Chat message and preserves tool restrictions', async () => {
	for (const kind of ['Cowork', 'Code'] as const) {
		const f = fixture(kind);
		using resources = f.resources;
		await f.model.initialize();
		const chat = kind === 'Cowork';
		assert.equal(f.model.inputState.supportsDeepSearch, chat);
		await f.configuration.updateValue('chat.tools.disabled', ['image_search']);
		await f.model.send('Find papers', undefined, [{ kind: 'toolSelection', name: 'Tools', content: '["edit"]' }], { deepSearch: true });
		assert.deepEqual(f.starts[0].input, [
			{ type: 'toolSelection', disabled: ['edit', 'image_search'], ...(chat && { deepSearch: true }) },
			{ type: 'text', text: 'Find papers' },
		]);
		await f.model.send('Next');
		assert.deepEqual(f.starts[1].input[0], { type: 'toolSelection', disabled: ['image_search'] });
	}
});

test('Deep search survives first-send materialization alongside an artifact selection', async () => {
	const f = creationDraftFixture();
	using resources = f.resources;
	await f.model.initialize();
	assert.equal(f.model.inputState.supportsDeepSearch, true);
	await f.model.send('Write a sourced guide', undefined, undefined, { deepSearch: true });
	assert.deepEqual(f.starts[0].input, [
		{ type: 'toolSelection', artifact: { type: 'create', kind: 'docs' }, deepSearch: true, disabled: [] },
		{ type: 'text', text: 'Write a sourced guide' },
	]);
	assert.equal(f.model.untitledSessionId, undefined);
});

test('An ordinary follow-up starts its own turn during Deep search unless explicitly steering', async () => {
	const f = fixture('Cowork', async threadId => {
		const value = snapshot(threadId, 1, true);
		const turn = { ...value.thread.turns[0], deepSearch: true };
		return { ...value, thread: { ...value.thread, turns: [turn] }, updates: [] };
	}, true);
	using resources = f.resources;
	await f.model.initialize();
	assert.ok(f.model instanceof AshChatModel);
	f.model.queueRepliesByDefault = false;
	assert.equal(f.model.thread?.turns[0].deepSearch, true);
	await f.model.send('This is a new request');
	assert.equal(f.steers.length, 0);
	assert.deepEqual(f.queues[0].input, [{ type: 'text', text: 'This is a new request' }]);
	await f.model.send('Focus on page two', undefined, undefined, { queue: ChatRequestQueueKind.Steering });
	assert.equal(f.steers.length, 1);
});

test('Deep search queues a separate turn even when Chat normally steers a running reply', async () => {
	const f = fixture('Cowork', undefined, true);
	using resources = f.resources;
	await f.model.initialize();
	await f.model.send('Check the sources', undefined, undefined, { deepSearch: true, queue: ChatRequestQueueKind.Steering });
	assert.equal(f.steers.length, 0);
	assert.deepEqual(f.queues[0].input, [
		{ type: 'toolSelection', disabled: [], deepSearch: true },
		{ type: 'text', text: 'Check the sources' },
	]);
	await f.model.send('Continue', undefined, undefined, { queue: ChatRequestQueueKind.Steering });
	assert.equal(f.steers.length, 1);
});

test('Tool preferences narrow the picker, new messages and queued turns without replacing chat choices', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	await f.model.initialize();
	const key = 'chat.tools.disabled';
	for (const invalid of [['bad name'], ['tool', 'tool'], [''], [1]]) await assert.rejects(f.configuration.updateValue(key, invalid));
	await f.configuration.updateValue(key, ['read_file']);
	assert.ok(f.model.toolScope?.disabled?.includes('read_file'));
	await f.model.send('Read', undefined, [{ kind: 'toolSelection', name: 'Tools', content: '["read_file","edit"]' }]);
	assert.deepEqual(f.starts[0].input[0], { type: 'toolSelection', disabled: ['read_file', 'edit'] });
	await f.chat.queueTurn({ sessionId: 'session', threadId: 'A', expectedSequence: 2, text: 'Next', toolScope: { allowed: ['edit'] } });
	assert.deepEqual(f.queues[0].input[0], { type: 'toolSelection', disabled: ['read_file'], allowed: ['edit'] });
	await f.configuration.updateValue(key, []);
	assert.deepEqual(f.model.toolScope?.disabled, undefined);
});

test('Artifact intent follows start and queued Turns while preserving user-disabled tools', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	const options = {
		sessionId: 'session', threadId: 'A', expectedSequence: 1, text: 'Extend the sheet',
		contexts: [{ name: 'Tools', kind: 'toolSelection' as const, content: '["canvas_list"]' }],
		toolScope: { artifact: { type: 'bound', kind: 'sheet', bindingId: 'target', origin: 'code' } as const },
	};
	await f.chat.startTurn(options);
	await f.chat.queueTurn(options);
	for (const turn of [f.starts[0], f.queues[0]]) {
		assert.deepEqual(turn.input, [
			{ type: 'toolSelection', disabled: ['canvas_list'], artifact: { type: 'bound', kind: 'sheet', bindingId: 'target', origin: 'code' } as const },
			{ type: 'text', text: options.text },
		]);
	}
});

test('invalid attachment spans fail before start queue or steering can dispatch', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	for (const reference of [{ start: -1, end: 2 }, { start: 0.5, end: 2 }, { start: 0, end: 4 }, { start: 1, end: 1 }, { start: NaN, end: 2 }]) {
		const options = { sessionId: 'session', threadId: 'A', expectedSequence: 1, approvalMode: 'manual' as const, text: 'abc', contexts: [{ name: 'bad', content: 'Captured', reference }] };
		await assert.rejects(f.chat.startTurn(options), /attachment position/);
		await assert.rejects(f.chat.queueTurn(options), /attachment position/);
		await assert.rejects(f.chat.steerTurn({ ...options, turnId: 'turn-A' }), /attachment position/);
	}
	await assert.rejects(f.chat.startTurn({
		sessionId: 'session', threadId: 'A', expectedSequence: 1, text: 'abc', contexts: [
			{ name: 'a', content: 'A', reference: { start: 0, end: 2 } },
			{ name: 'b', content: 'B', reference: { start: 1, end: 3 } },
		]
	}), /attachment position/);
	assert.deepEqual([f.starts, f.queues, f.steers], [[], [], []]);
});

test('invalid attachment positions explain recovery in Chinese', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	const messages = chineseCatalog.bundles;
	setNlsMessages('zh-CN', messages);
	try {
		await assert.rejects(f.chat.startTurn({
			sessionId: 'session', threadId: 'A', expectedSequence: 1, text: 'abc', contexts: [
				{ name: 'bad', content: 'Captured', reference: { start: 0, end: 4 } },
			]
		}), { message: '附件位置已与这条消息不匹配。请移除附件后重新添加。' });
	} finally {
		resetNlsResolver();
	}
});

test('Code keeps transient subscription failures retryable and only recovers a confirmed missing thread', async () => {
	let offline = true;
	const f = fixture('Code', async threadId => {
		if (threadId === 'B' && offline) throw new Error('Offline');
		return { ...snapshot(threadId), updates: [] };
	});
	using resources = f.resources;
	await f.model.initialize();
	const missing: string[][] = [];
	using model = new ChatWidgetModel({
		selection: { kind: 'session', active: { session: f.session, threadId: 'B' } },
		recoverMissingThread: (sessionId, threadId) => {
			missing.push([sessionId, threadId]);
			return true;
		},
	}, f.chat, f.sessions, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, f.contextKeys);
	await model.initialize();
	assert.equal(model.historyStatus?.kind, 'history');
	assert.deepEqual(missing, []);
	offline = false;
	await model.historyStatus!.action.run();
	assert.equal(model.historyStatus, undefined);
	f.threadApi.read = async () => { throw new ChatThreadNotFoundError(); };
	f.updates.fire({ sessionId: 'session', threadId: 'B', durableSequence: 2, update: { type: 'committed', event: { type: 'turnCompleted', turnId: 'turn-B' } } });
	await waitFor(() => missing.length > 0 || model.historyStatus !== undefined);
	assert.deepEqual(missing, [['session', 'B']]);
	assert.equal(model.historyStatus, undefined);
});

test('Code reports history subscription and reconciliation separately without conversation data', async () => {
	const f = fixture('Code', async threadId => {
		if (threadId === 'B') throw new Error('Fixture subscription failed');
		return { ...snapshot(threadId, 1), updates: [] };
	});
	using resources = f.resources;
	assert.ok(f.model instanceof ChatWidgetModel);
	const results: Parameters<Parameters<ChatWidgetModel['onDidFinishHistoryBinding']>[0]>[0][] = [];
	using listener = f.model.onDidFinishHistoryBinding(result => results.push(result));
	await f.model.initialize();
	await f.model.selectThread({ session: f.session, threadId: 'B' });
	assert.deepEqual(results.map(result => result.outcome), ['bound', 'failed']);
	assert.equal(typeof results[0]?.subscriptionMs, 'number');
	assert.equal(typeof results[0]?.reconciliationMs, 'number');
	assert.equal(results[1]?.subscriptionMs, undefined);
	assert.ok(results.every(result => !('threadId' in result) && !('error' in result)));
});

test('Code transcript updates preserve live body revisions across stale reads and same-ID navigation', async () => {
	const original = messageHistory('A', 1, 'Committed body');
	const f = fixture('Code', async threadId => ({ ...(threadId === 'A' ? original : messageHistory(threadId, 1, 'Other thread body')), updates: [] }));
	using resources = f.resources;
	await f.model.initialize();
	const oldRead = new DeferredPromise<ThreadRead>();
	let readStarted = false;
	f.threadApi.read = async () => { readStarted = true; return oldRead.p; };
	f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: 2, update: { type: 'committed', event: { type: 'turnCompleted', turnId: 'shared-turn' } } });
	await waitFor(() => readStarted);
	const live = { type: 'item' as const, entryId: 'item:shared-id', turnId: 'shared-turn', item: { type: 'agentMessage' as const, itemId: 'shared-id', turnId: 'shared-turn', text: 'Live body with appended output' }, transient: true };
	f.transcripts.fire({ sessionId: 'session', threadId: 'A', durableSequence: 2, revision: 2, changes: [{ type: 'upsert', entry: live }] });
	const stale = messageHistory('A', 2, 'Older read body');
	await oldRead.complete({ ...stale, transcript: { ...stale.transcript, revision: 1 } });
	await waitFor(() => f.model.thread?.sequence === 2);
	assert.equal(f.model.items[0].text, live.item.text);
	assert.equal(original.thread.turns[0].items[0].type === 'agentMessage' && original.thread.turns[0].items[0].text, 'Committed body');
	await f.model.selectThread({ session: f.session, threadId: 'B' });
	assert.equal(f.model.items[0].text, 'Other thread body');
	f.transcripts.fire({ sessionId: 'session', threadId: 'A', durableSequence: 3, revision: 3, changes: [{ type: 'upsert', entry: { ...live, item: { ...live.item, text: 'Late body for retired A' } } }] });
	assert.equal(f.model.items[0].text, 'Other thread body');
	await f.model.selectThread({ session: f.session, threadId: 'A' });
	assert.equal(f.model.items[0].text, 'Committed body');
});

for (const kind of ['Code', 'Cowork'] as const) test(`${kind} model releases both body projections and ignores a snapshot completing after disposal`, async () => {
	const f = fixture(kind, async () => ({ ...messageHistory('A', 1, 'Retained body'.repeat(1024)), updates: [] }));
	using resources = f.resources;
	await f.model.initialize();
	assert.equal(f.model.items.length, 1);
	const pending = new DeferredPromise<ThreadRead>();
	let reads = 0;
	f.threadApi.read = async () => { reads++; return pending.p; };
	let unsubscribed = 0;
	f.threadApi.unsubscribe = async () => { unsubscribed++; };
	f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: 2, update: { type: 'committed', event: { type: 'turnCompleted', turnId: 'shared-turn' } } });
	await waitFor(() => reads === 1);
	f.transcripts.fire({ sessionId: 'session', threadId: 'A', durableSequence: 2, revision: 4, changes: [] });
	await turnTask();
	f.model.dispose();
	assert.equal(f.model.thread, undefined);
	assert.deepEqual(f.model.items, []);
	if (f.model instanceof ChatWidgetModel) assert.equal(f.model.olderHistory, undefined);
	await pending.complete(messageHistory('A', 2, 'Late replacement body'));
	await waitFor(() => unsubscribed === 1);
	await turnTask();
	assert.equal(reads, 1);
	assert.equal(f.model.thread, undefined);
	assert.deepEqual(f.model.items, []);
});

test('Code a repeatedly stale bounded snapshot stops at the replacement read and exposes an explicit retry', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	await f.model.initialize();
	assert.ok(f.model instanceof ChatWidgetModel);
	const model = f.model;
	const pending = new DeferredPromise<ThreadRead>();
	const unexpected = new DeferredPromise<ThreadRead>();
	const stale = { ...snapshot('A', 2), history: { hasOlderTurns: false } };
	let reads = 0;
	f.threadApi.read = () => {
		reads++;
		if (reads === 1) return pending.p;
		if (reads === 2) return Promise.resolve(stale);
		// Bound the failing behavior too: an automatic third read must fail
		// the count assertion instead of starving the test runner's event loop.
		return unexpected.p;
	};
	const notify = (sequence: number) => f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: sequence, update: { type: 'committed', event: { type: 'turnCompleted', turnId: 'turn-A' } } });
	notify(2);
	await waitFor(() => reads === 1);
	notify(3);
	await turnTask();
	await pending.complete(stale);
	await waitFor(() => model.historyStatus !== undefined || reads > 2);
	assert.equal(reads, 2);
	assert.equal(model.historyStatus?.kind, 'live');
	assert.equal(model.state, 'error');
	assert.equal(model.thread?.sequence, 1);
	await turnTask();
	assert.equal(reads, 2);
	f.threadApi.read = async () => {
		reads++;
		return { ...snapshot('A', 3), history: { hasOlderTurns: false } };
	};
	await model.historyStatus!.action.run();
	assert.equal(reads, 3);
	assert.equal(model.historyStatus, undefined);
	assert.equal(model.thread?.sequence, 3);
	assert.equal(model.state, 'ready');
	assert.equal(f.starts.length, 0);
});

for (const kind of ['Code', 'Cowork'] as const) {
	test(`${kind} a queued notification cannot refresh another selection or suppress its new generation`, async () => {
		const f = fixture(kind);
		using resources = f.resources;
		await f.model.initialize();
		const reads: string[] = [];
		f.threadApi.read = async ({ threadId }) => {
			reads.push(threadId);
			return snapshot(threadId, 2);
		};
		const notify = (threadId: string) => f.updates.fire({ sessionId: 'session', threadId, durableSequence: 2, update: { type: 'committed', event: { type: 'turnCompleted', turnId: `turn-${threadId}` } } });
		notify('A');
		await f.model.selectThread({ session: f.session, threadId: 'B' });
		await turnTask();
		assert.deepEqual(reads, []);
		notify('B');
		const selecting = f.model.selectThread({ session: f.session, threadId: 'A' });
		notify('A');
		await selecting;
		await waitFor(() => f.model.thread?.sequence === 2);
		assert.deepEqual(reads, ['A']);
		assert.equal(f.model.threadId, 'A');
		assert.equal(f.model.error, undefined);
	});

	test(`${kind} Thread and transcript notification bursts share one read and one replacement`, async () => {
		const f = fixture(kind);
		using resources = f.resources;
		await f.model.initialize();
		const reads: DeferredPromise<ThreadRead>[] = [];
		f.threadApi.read = () => {
			const read = new DeferredPromise<ThreadRead>();
			reads.push(read);
			return read.p;
		};
		for (let sequence = 2; sequence <= 151; sequence++) {
			f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: sequence, update: { type: 'committed', event: { type: 'turnCompleted', turnId: 'turn-A' } } });
			f.transcripts.fire({ sessionId: 'session', threadId: 'A', durableSequence: sequence, revision: sequence + 2, changes: [] });
			// Separate scheduling turns reproduce a burst that microtask-only
			// coalescing cannot contain while the backend read is still pending.
			if (sequence % 10 === 0) await turnTask();
		}
		await turnTask();
		assert.equal(reads.length, 1);
		await reads[0]!.complete(snapshot('A', 2));
		await waitFor(() => reads.length === 2);
		await reads[1]!.complete(snapshot('A', 151));
		await waitFor(() => f.model.thread?.sequence === 151);
		await turnTask();
		assert.equal(reads.length, 2);
		assert.equal(f.model.error, undefined);
	});

	for (const failed of [false, true]) {
		test(`${kind} a queued post-write refresh ${failed ? 'reports its own error without retrying the write' : 'waits for a fresh snapshot without repeating the write'}`, async () => {
			const f = fixture(kind);
			using resources = f.resources;
			await f.model.initialize();
			const reads: DeferredPromise<ThreadRead>[] = [];
			f.threadApi.read = () => {
				const read = new DeferredPromise<ThreadRead>();
				reads.push(read);
				return read.p;
			};
			f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: 2, update: { type: 'committed', event: { type: 'turnCompleted', turnId: 'turn-A' } } });
			await waitFor(() => reads.length === 1);
			let submitted = false;
			const submitting = f.model.send('Write once').then(() => { submitted = true; });
			await waitFor(() => f.starts.length === 1);
			await turnTask();
			assert.equal(reads.length, 1);
			assert.equal(submitted, false);
			await reads[0]!.error(new Error('Obsolete read failed'));
			await waitFor(() => reads.length === 2);
			assert.equal(f.model.error, undefined);
			if (failed) await reads[1]!.error(new Error('Post-write read failed'));
			else await reads[1]!.complete(snapshot('A', 3));
			await submitting;
			await turnTask();
			assert.equal(f.starts.length, 1);
			assert.equal(reads.length, 2);
			assert.equal(f.model.state, failed ? 'error' : 'ready');
			if (failed) assert.match(f.model.error ?? '', /Post-write read failed/);
			else assert.equal(f.model.thread?.sequence, 3);
		});
	}

	for (const failed of [false, true]) {
		test(`${kind} an invalidated read from an earlier A-B-A generation cannot drain or replace the current refresh after ${failed ? 'failure' : 'completion'}`, async () => {
			const f = fixture(kind);
			using resources = f.resources;
			await f.model.initialize();
			const reads: DeferredPromise<ThreadRead>[] = [];
			f.threadApi.read = () => {
				const read = new DeferredPromise<ThreadRead>();
				reads.push(read);
				return read.p;
			};
			const notify = (sequence: number) => f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: sequence, update: { type: 'committed', event: { type: 'turnCompleted', turnId: 'turn-A' } } });
			notify(2);
			await waitFor(() => reads.length === 1);
			notify(3);
			await turnTask();
			assert.equal(reads.length, 1);
			await f.model.selectThread({ session: f.session, threadId: 'B' });
			await f.model.selectThread({ session: f.session, threadId: 'A' });
			notify(2);
			await waitFor(() => reads.length === 2);
			if (failed) await reads[0]!.error(new Error('Retired A failure'));
			else await reads[0]!.complete(messageHistory('A', 99, 'Retired A body'));
			await turnTask();
			assert.equal(reads.length, 2);
			assert.equal(f.model.thread?.sequence, 1);
			assert.equal(f.model.error, undefined);
			notify(3);
			await turnTask();
			assert.equal(reads.length, 2);
			await reads[1]!.complete(snapshot('A', 2));
			await waitFor(() => reads.length === 3);
			await reads[2]!.complete(snapshot('A', 3));
			await waitFor(() => f.model.thread?.sequence === 3);
			assert.deepEqual(f.model.items, []);
		});
	}
}

for (const kind of ['Code', 'Cowork'] as const) {
	if (kind === 'Code') for (const aba of [false, true]) {
		test(`${kind} advisor lifetime cancels a delayed question on ${aba ? 'A-B-A' : 'A-B'}`, async () => {
			const f = fixture(kind); using resources = f.resources; await f.model.initialize();
			const pending = new DeferredPromise<AdvisorConfig | null>(); const started = new DeferredPromise<void>();
			f.modelApi.readAdvisorDefault = () => { void started.complete(); return pending.p; };
			const result = (f.model as ChatWidgetModel).executeServerCommand('advisor', 'Private A question').then(() => undefined, error => error);
			await started.p; await f.model.selectThread({ session: f.session, threadId: 'B' }); if (aba) await f.model.selectThread({ session: f.session, threadId: 'A' });
			const state = f.model.state; const error = f.model.error;
			await pending.complete({ model: { provider: 'provider', model: 'advisor' }, enabled: true, maxCalls: 3, maxOutputTokens: 2048 });
			assert.ok(isCancellationError(await result)); assert.equal(f.consults.length, 0); assert.equal(f.model.state, state); assert.equal(f.model.error, error);
		});
		test(`${kind} compact lifetime cancels a delayed subscription on ${aba ? 'A-B-A' : 'A-B'}`, async () => {
			const pending = new DeferredPromise<ThreadSubscription>(); let first = true;
			const f = fixture(kind, async threadId => { if (first) { first = false; return pending.p; } return { ...snapshot(threadId), updates: [] }; }); using resources = f.resources;
			const result = (f.model as ChatWidgetModel).executeServerCommand('compact', '').then(() => undefined, error => error);
			await f.model.selectThread({ session: f.session, threadId: 'B' }); if (aba) await f.model.selectThread({ session: f.session, threadId: 'A' });
			const state = f.model.state; const error = f.model.error;
			await pending.complete({ ...snapshot('A'), updates: [] });
			assert.ok(isCancellationError(await result)); assert.equal(f.compacts.length, 0); assert.equal(f.model.state, state); assert.equal(f.model.error, error);
		});
	}
	test(`${kind} captured submission rejects cancellation and preserves its supplied identity`, async () => {
		const f = fixture(kind); using resources = f.resources; await f.model.initialize();
		const signal = new AbortController(); signal.abort();
		await assert.rejects(f.model.send('Retired speech', undefined, undefined, { commandId: 'voice-task', source: { sessionId: 'session', threadId: 'A' }, signal: signal.signal }), isCancellationError);
		assert.equal(f.starts.length, 0);
		await f.model.send('Owned speech', undefined, undefined, { commandId: 'voice-task', source: { sessionId: 'session', threadId: 'A' } });
		assert.equal(f.starts.length, 1); assert.equal(f.starts[0]!.commandId, 'voice-task'); assert.equal('source' in f.starts[0]!, false); assert.equal('signal' in f.starts[0]!, false);
	});
	for (const failed of [false, true]) {
		test(`${kind} snapshot refresh retires an earlier ${failed ? 'error' : 'snapshot'} before reading accumulated updates`, async () => {
			const f = fixture(kind);
			using resources = f.resources;
			await f.model.initialize();
			const reads: DeferredPromise<ThreadRead>[] = [];
			f.threadApi.read = () => {
				const read = new DeferredPromise<ThreadRead>();
				reads.push(read);
				return read.p;
			};
			const emit = (sequence: number) => f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: sequence, update: { type: 'committed', event: { type: 'turnCompleted', turnId: 'turn-A' } } });
			emit(2);
			await waitFor(() => reads.length === 1);
			emit(3);
			await turnTask();
			assert.equal(reads.length, 1);
			if (failed) await reads[0]!.error(new Error('Old snapshot failure')); else await reads[0]!.complete(snapshot('A', 2));
			await waitFor(() => reads.length === 2);
			assert.equal(f.model.error, undefined);
			await reads[1]!.complete(snapshot('A', 3)); await waitFor(() => f.model.thread?.sequence === 3);
			await turnTask(); assert.equal(f.model.thread?.sequence, 3); assert.equal(f.model.thread?.title, 'Sequence 3'); assert.equal(f.model.error, undefined); assert.equal(f.model.state, 'ready');
		});
	}
	test(`${kind} owner offer received before subscribe survives hydration and retires on reconnect`, async () => {
		const pending = new DeferredPromise<ThreadSubscription>();
		const f = fixture(kind, () => pending.p, true);
		using resources = f.resources;
		const offer = approval('owned');
		f.offers.fire(offer);
		// The service owns the offer while the widget's initial snapshot is in flight.
		assert.equal(f.chat.getInteractionOffer('session', 'A'), offer);
		await pending.complete({ ...snapshot('A', 1, true), updates: [] });
		await f.model.initialize();
		assert.equal(f.model.interaction, offer.interaction);
		assert.equal(f.model.inputState.interaction, offer.interaction);

		f.reconnect();
		assert.equal(f.chat.getInteractionOffer('session', 'A'), undefined);
		assert.equal(f.model.interaction, undefined);
		assert.equal(f.model.inputState.interaction, undefined);
		f.offers.fire(approval('retired-connection'));
		await turnTask();
		assert.equal(f.chat.getInteractionOffer('session', 'A'), undefined);
		assert.equal(f.model.interaction, undefined);
		assert.equal(f.model.inputState.interaction, undefined);
	});
	for (const failed of [false, true]) {
		test(`${kind} old approval ${failed ? 'error' : 'completion'} cannot erase the next A-B-A offer`, async () => {
			const f = fixture(kind, undefined, true); using resources = f.resources; await f.model.initialize();
			const pending = new DeferredPromise<{ sequence: number; }>(); f.turnApi.resolveInteraction = () => pending.p;
			f.offers.fire(approval('old')); const result = f.model.resolveInteraction({ type: 'approval', response: { decision: 'decline' } }).then(() => undefined, error => error);
			await f.model.selectThread({ session: f.session, threadId: 'B' }); await f.model.selectThread({ session: f.session, threadId: 'A' }); f.offers.fire(approval('new')); const phase = f.model.state;
			if (failed) await pending.error(new Error('Old response failed')); else await pending.complete({ sequence: 2 }); await result;
			assert.equal(f.model.interaction?.requestId, 'new'); assert.equal(f.model.inputState.interaction?.requestId, 'new'); assert.equal(f.model.state, phase); assert.equal(f.model.error, undefined);
		});
	}
	test(`${kind} voice transcript survives live updates and reconnect snapshots`, async () => {
		const f = fixture(kind); using resources = f.resources; await f.model.initialize();
		const speech = { itemId: 'speech', voiceSessionId: 'voice', mediaEpoch: 1, speaker: 'user' as const, text: 'Spoken task', startMs: 0, endMs: 100, afterItemId: null };
		f.transcripts.fire({ sessionId: 'session', threadId: 'A', durableSequence: 1, revision: 2, changes: [{ type: 'upsert', entry: { type: 'voiceTranscript', entryId: 'voice:speech', transcript: speech } }] });
		assert.deepEqual(f.model.items.map(item => [item.id, item.type, item.text]), [['voice:speech', 'voiceTranscript', 'Spoken task']]);
		f.threadApi.subscribe = async () => { const value = snapshot('A', 3); return { ...value, transcript: { ...value.transcript, entries: [{ type: 'voiceTranscript', entryId: 'voice:speech', transcript: { ...speech, text: 'Restored task' } }] }, updates: [] }; };
		f.reconnect(); await waitFor(() => f.model.items[0]?.text === 'Restored task'); assert.equal(f.model.items[0]?.type, 'voiceTranscript');
	});
}

test('queued submission cannot dispatch with an already cancelled owner', async () => {
	const f = fixture('Code'); using resources = f.resources; await f.model.initialize();
	const signal = new AbortController(); signal.abort();
	await assert.rejects(f.chat.queueTurn({ sessionId: 'session', threadId: 'A', expectedSequence: 1, text: 'Old queue', signal: signal.signal }), isCancellationError);
	assert.equal(f.queues.length, 0);
});

test('stopping an early send releases it before shared history initialization finishes', async () => {
	const history = new DeferredPromise<ThreadSubscription>();
	const f = fixture('Code', () => history.p);
	using resources = f.resources;
	const initializing = f.model.initialize();
	const cancelled = DeferredPromise.fromPromise(assert.rejects(f.model.send('Waiting for history'), isCancellationError));
	try {
		await f.model.interrupt();
		await waitFor(() => cancelled.isSettled);
		await cancelled.p;
		assert.equal(history.isSettled, false);
	} finally {
		await history.complete({ ...snapshot('A'), updates: [] });
		await initializing;
	}
	assert.deepEqual(f.starts, []);
	await f.model.send('After stop');
	assert.equal(f.starts.length, 1);
});

test('each stop retires only the submissions already waiting for dispatch on this chat', async () => {
	const f = fixture('Code', undefined, true);
	using resources = f.resources;
	await f.model.initialize();
	const dispatch = f.sessions.sendRequest;
	const waiting: DeferredPromise<void>[] = [];
	f.sessions.sendRequest = async (...args) => {
		const gate = new DeferredPromise<void>();
		waiting.push(gate);
		await gate.p;
		await dispatch(...args);
	};
	const send = (text: string, queue: ChatRequestQueueKind) => f.model.send(text, undefined, undefined, { queue });
	const first = assert.rejects(send('before stop', ChatRequestQueueKind.Queued), isCancellationError);
	await waitFor(() => waiting.length === 1);
	await f.model.interrupt();
	const second = assert.rejects(send('before second stop', ChatRequestQueueKind.Steering), isCancellationError);
	await waitFor(() => waiting.length === 2);
	await f.model.interrupt();
	const next = send('after stop', ChatRequestQueueKind.Queued);
	await waitFor(() => waiting.length === 3);
	await Promise.all(waiting.map(gate => gate.complete()));
	await Promise.all([first, second, next]);
	assert.deepEqual(f.queues.map(request => request.input), [[{ type: 'text', text: 'after stop' }]]);
	assert.equal(f.steers.length, 0);
	assert.equal(f.model.state, 'ready');
});

for (const retire of ['switch', 'dispose'] as const) {
	test(`queued submission cannot leave its original chat after ${retire}`, async () => {
		const f = fixture('Code', undefined, true);
		using resources = f.resources;
		await f.model.initialize();
		const dispatch = f.sessions.sendRequest;
		const entered = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		f.sessions.sendRequest = async (...args) => {
			await entered.complete();
			await release.p;
			await dispatch(...args);
		};
		const result = assert.rejects(f.model.send('Old message', undefined, undefined, { queue: ChatRequestQueueKind.Queued }), isCancellationError);
		await entered.p;
		if (retire === 'switch') {
			await f.model.selectThread({ session: f.session, threadId: 'B' });
			await f.model.selectThread({ session: f.session, threadId: 'A' });
		} else {
			f.model.dispose();
		}
		await release.complete();
		await result;
		assert.deepEqual(f.queues, []);
	});
}

test('queue and steering preserve the source-owned idempotency key', async () => {
	const f = fixture('Code'); using resources = f.resources; await f.model.initialize();
	await f.chat.queueTurn({ sessionId: 'session', threadId: 'A', expectedSequence: 1, text: 'Queue', approvalMode: 'manual', commandId: 'owned-queue' });
	await f.chat.steerTurn({ sessionId: 'session', threadId: 'A', expectedSequence: 1, turnId: 'turn-A', text: 'Steer', commandId: 'owned-steer' });
	assert.equal(f.queues[0]!.commandId, 'owned-queue'); assert.equal(f.steers[0]!.commandId, 'owned-steer');
});

for (const kind of ['Code', 'Cowork'] as const) {
	test(`${kind} failed interruption rejects before a follow-up can be sent`, async () => {
		const f = fixture(kind, undefined, true);
		using resources = f.resources;
		await f.model.initialize();
		const failure = new Error('Synthetic interruption failure');
		f.turnApi.interrupt = async () => { throw failure; };
		await assert.rejects(async () => {
			await f.model.interrupt();
			await f.model.send('Keep this follow-up unsent');
		}, error => error === failure);
		assert.equal(f.model.error, failure.message);
		assert.equal(f.model.inputState.canInterrupt, true);
		assert.deepEqual({ starts: f.starts, queues: f.queues, steers: f.steers }, { starts: [], queues: [], steers: [] });
	});

	for (const failed of [false, true]) {
		test(`${kind} interrupt ${failed ? 'error' : 'completion'} cannot rewrite a new A-B-A operation`, async () => {
			const f = fixture(kind, undefined, true); using resources = f.resources; await f.model.initialize();
			const pending = new DeferredPromise<{ sequence: number; }>();
			const targets: Parameters<IAgentTurnService['interrupt']>[0][] = [];
			f.turnApi.interrupt = input => { targets.push(input); return pending.p; };
			const interrupting = f.model.interrupt().then(() => undefined, error => error);
			await f.model.selectThread({ session: f.session, threadId: 'B' }); await f.model.selectThread({ session: f.session, threadId: 'A' });
			f.offers.fire(approval('next-operation')); const state = f.model.state;
			if (failed) await pending.error(new Error('Retired interrupt failed')); else await pending.complete({ sequence: 2 });
			const result = await interrupting;
			if (failed) assert.match(result.message, /Retired interrupt failed/u); else assert.equal(result, undefined);
			assert.equal(targets.length, 1); assert.equal(targets[0]!.threadId, 'A'); assert.equal(targets[0]!.turnId, 'turn-A');
			assert.equal(f.model.interaction?.requestId, 'next-operation'); assert.equal(f.model.state, state); assert.equal(f.model.error, undefined);
		});
		test(`${kind} approval ${failed ? 'error' : 'completion'} retains a replacement request in the same Thread`, async () => {
			const f = fixture(kind, undefined, true); using resources = f.resources; await f.model.initialize();
			const pending = new DeferredPromise<{ sequence: number; }>(); f.turnApi.resolveInteraction = () => pending.p;
			f.offers.fire(approval('first')); const resolving = f.model.resolveInteraction({ type: 'approval', response: { decision: 'approveOnce' } }).then(() => undefined, error => error);
			f.offers.fire(approval('replacement')); const state = f.model.state;
			if (failed) await pending.error(new Error('First request failed')); else await pending.complete({ sequence: 2 }); await resolving;
			assert.equal(f.model.interaction?.requestId, 'replacement'); assert.equal(f.model.state, state); assert.equal(f.model.error, undefined);
		});
	}
	test(`${kind} replacement refresh cannot roll back a newer sequence returned by the retired read`, async () => {
		const f = fixture(kind);
		using resources = f.resources;
		await f.model.initialize();
		const reads: DeferredPromise<ThreadRead>[] = [];
		f.threadApi.read = () => {
			const read = new DeferredPromise<ThreadRead>();
			reads.push(read);
			return read.p;
		};
		const emit = (sequence: number) => f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: sequence, update: { type: 'committed', event: { type: 'turnCompleted', turnId: 'turn-A' } } });
		emit(2);
		await waitFor(() => reads.length === 1);
		emit(3);
		await turnTask();
		assert.equal(reads.length, 1);
		await reads[0]!.complete(snapshot('A', 4)); await waitFor(() => reads.length === 2);
		assert.equal(f.model.thread?.sequence, 4);
		await reads[1]!.complete(snapshot('A', 3)); await turnTask();
		assert.equal(f.model.thread?.title, 'Sequence 4'); assert.equal(f.model.error, undefined);
	});
	test(`${kind} submission cannot borrow a different Thread source identity`, async () => {
		const f = fixture(kind); using resources = f.resources; await f.model.initialize();
		await assert.rejects(f.model.send('A request', undefined, undefined, { source: { sessionId: 'session', threadId: 'B' }, commandId: 'foreign-source' }), isCancellationError);
		assert.equal(f.starts.length, 0); assert.equal(f.model.threadId, 'A'); assert.equal(f.model.state, 'ready'); assert.equal(f.model.error, undefined);
	});
}

for (const kind of ['Code', 'Cowork'] as const) {
	for (const newer of [false, true]) {
		test(`${kind} cancelled send ${newer ? 'retains the newer operation' : 'leaves the same composer usable'}`, async () => {
			const f = fixture(kind); using resources = f.resources; await f.model.initialize();
			const pending: DeferredPromise<{ turnId: string; sequence: number; }>[] = [];
			f.turnApi.start = () => { const request = new DeferredPromise<{ turnId: string; sequence: number; }>(); pending.push(request); return request.p; };
			const controller = new AbortController();
			const sending = f.model.send('Cancelled request', undefined, undefined, { signal: controller.signal }).then(() => undefined, (error: unknown) => error);
			await waitFor(() => pending.length === 1); controller.abort();
			const next = newer ? f.model.send('New request') : undefined;
			if (newer) await waitFor(() => pending.length === 2);
			await pending[0]!.error(canceled()); assert.ok(isCancellationError(await sending));
			assert.equal(f.model.state, newer ? 'submitting' : 'ready'); assert.equal(f.model.error, undefined);
			if (newer) { await pending[1]!.complete({ turnId: 'next', sequence: 2 }); await next; assert.equal(f.model.state, 'ready'); }
		});
	}
}

for (const kind of ['Code', 'Cowork'] as const) {
	test(`${kind} phone waits for the current thread and never replays an approval answered elsewhere`, async () => {
		using changes = new Emitter<void>();
		let status: IAppServerConnectionRecovery['status'] = 'idle';
		const rebound = new DeferredPromise<ThreadSubscription>();
		let reads = 0;
		const f = fixture(kind, async id => ++reads === 1 ? { ...snapshot(id, 1, true), updates: [] } : rebound.p,
			true, false, undefined, undefined, {
			get status() { return status; }, error: undefined, onDidChange: changes.event, reconnect: async () => { },
		});
		using resources = f.resources;
		await f.model.initialize();
		let decisions = 0;
		f.turnApi.resolveInteraction = async () => { decisions++; return { sequence: 2 }; };
		f.offers.fire(approval('old'));
		assert.equal(f.model.inputState.interaction?.requestId, 'old');
		const respond = () => f.model.resolveInteraction({ type: 'approval', response: { decision: 'approveOnce' } }, 'old');
		status = 'suspended';
		changes.fire();
		assert.equal(f.model.inputState.inputBlocked, true);
		assert.equal(f.model.inputState.canInterrupt, false);
		assert.equal(f.model.inputState.interaction, undefined);
		await assert.rejects(respond(), isCancellationError);
		await assert.rejects(f.model.send('unsent'), isCancellationError);
		f.reconnect();
		status = 'idle';
		changes.fire();
		await waitFor(() => reads === 2);
		assert.equal(f.model.inputState.inputBlocked, true);
		await assert.rejects(respond(), isCancellationError);
		await rebound.complete({ ...snapshot('A', 2, false), updates: [] });
		await waitFor(() => f.model.state === 'ready');
		assert.equal(f.model.inputState.interaction, undefined);
		await assert.rejects(respond(), isCancellationError);
		assert.equal(decisions, 0);
		assert.equal(f.starts.length + f.queues.length, 0);
	});
	test(`${kind} a displayed request identity cannot approve a replacement offer`, async () => {
		const f = fixture(kind, undefined, true); using resources = f.resources; await f.model.initialize();
		let calls = 0;
		f.turnApi.resolveInteraction = async () => { calls++; return { sequence: 2 }; };
		f.offers.fire(approval('displayed')); const displayed = f.model.inputState.interaction!.requestId;
		f.offers.fire(approval('replacement'));
		await assert.rejects(f.model.resolveInteraction({ type: 'approval', response: { decision: 'approveOnce' } }, displayed), isCancellationError);
		assert.equal(calls, 0); assert.equal(f.model.inputState.interaction?.requestId, 'replacement');
	});
	for (const operation of ['interrupt', 'approval'] as const) {
		test(`${kind} ${operation} cannot dispatch after a submitting-state listener navigates away`, async () => {
			const f = fixture(kind, undefined, true); using resources = f.resources; await f.model.initialize();
			let calls = 0; let changed = false; let navigation: Promise<void> | undefined;
			f.turnApi.interrupt = async () => { calls++; return { sequence: 2 }; };
			f.turnApi.resolveInteraction = async () => { calls++; return { sequence: 2 }; };
			f.offers.fire(approval('owned'));
			using listener = f.model.onDidChange(() => { if (!changed && f.model.state === 'submitting') { changed = true; navigation = f.model.selectThread({ session: f.session, threadId: 'B' }); } });
			if (operation === 'interrupt') await assert.rejects(f.model.interrupt(), isCancellationError);
			else await f.model.resolveInteraction({ type: 'approval', response: { decision: 'decline' } }).catch(() => { });
			await navigation;
			assert.equal(calls, 0); assert.equal(f.model.threadId, 'B'); assert.equal(f.model.state, 'ready'); assert.equal(f.model.error, undefined);
		});
	}
	test(`${kind} a latest refresh failure remains visible after an acknowledged submission`, async () => {
		const f = fixture(kind); using resources = f.resources; await f.model.initialize();
		f.threadApi.read = async () => { throw new Error('Latest read failed'); };
		await f.model.send('Acknowledged input');
		assert.equal(f.starts.length, 1);
		assert.equal(f.model.state, 'error');
		assert.equal(f.model.error, `Could not refresh this ${kind === 'Cowork' ? 'chat' : 'session'}: Error: Latest read failed`);
	});
}

test('desktop Code can send without choosing a project when a private folder is available', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	IsSessionsWindowContext.bindTo(f.contextKeys).set(true);
	const draft = { untitledSessionId: 'private', providerId: 'local-agent-host', title: 'New Chat', model: undefined, agent: undefined, workspace: { type: 'current' as const } };
	const sessions = {
		sendRequest: submitTestTurn(f.routedChat),
		hasDefaultSessionFolder: true, onDidChange: Event.None, untitledSessions: [draft],
		materializeUntitledSession: async () => ({ session: f.session, threadId: 'A' }),
		promoteUntitledSession: () => { },
	} as unknown as ISessionsManagementService;
	using model = new ChatWidgetModel({ selection: { kind: 'untitled', session: draft } }, f.chat, sessions, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, f.contextKeys);
	await model.initialize();
	assert.notEqual(model.inputState.inputBlocked, true);
	await model.send('Draft text');
	assert.equal(f.starts.length, 1);
});

test('Code keeps a directoryless draft editable and blocks sending and voice until a workspace is selected', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	IsSessionsWindowContext.bindTo(f.contextKeys).set(true);
	const draft = { untitledSessionId: 'directoryless', title: 'New Chat', model: undefined, agent: undefined, workspace: { type: 'current' as const } };
	let creations = 0;
	const sessions = {
		sendRequest: submitTestTurn(f.routedChat),
		onDidChange: Event.None,
		untitledSessions: [draft],
		materializeUntitledSession: async () => { creations++; return { session: f.session, threadId: 'A' }; },
		promoteUntitledSession: () => { },
	} as unknown as ISessionsManagementService;
	using model = new ChatWidgetModel({ selection: { kind: 'untitled', session: draft } }, f.chat, sessions, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, f.contextKeys);
	await model.initialize();
	let updates = 0;
	using listener = model.onDidChange(() => updates++);
	f.contextKeys.setContext(AgentWindowModeContext.key, 'chat');
	assert.notEqual(model.inputState.inputBlocked, true);
	f.contextKeys.setContext(AgentWindowModeContext.key, 'code');
	assert.equal(updates, 2);
	const messages = chineseCatalog.bundles;
	setNlsMessages('zh-CN', messages);
	try {
		const message = '请先选择项目，再发送消息。';
		assert.equal(model.inputState.status, undefined);
		assert.equal(model.inputState.inputBlocked, true);
		await assert.rejects(model.send('Draft text'), { message });
		await assert.rejects(model.prepareConversation(), { message });
		assert.equal(creations, 0);
		assert.equal(f.starts.length, 0);

		model.selectUntitledSession({ ...draft, workspace: { type: 'local', root: '/workspace' } });
		assert.equal(model.inputState.inputBlocked, true);
		model.selectUntitledSession({ ...draft, projectId: 'project', workspace: { type: 'local', root: '/workspace' } });
		assert.notEqual(model.inputState.inputBlocked, true);
		updates = 0;
		f.contextKeys.setContext(AgentWindowModeContext.key, 'chat');
		f.contextKeys.setContext(AgentWindowModeContext.key, 'code');
		assert.equal(updates, 0);
		await model.send('Draft text');
		assert.equal(creations, 1);
		assert.equal(f.starts.length, 1);
	} finally {
		resetNlsResolver();
	}
});

test('Code reopens and sends to the original directoryless conversation', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	const model = f.model;
	assert.ok(model instanceof ChatWidgetModel);
	await model.initialize();
	await model.selectThread({ session: copySession(f.session, { workspace: null }), threadId: 'A' });
	assert.ok(model.thread);
	assert.notEqual(model.inputState.inputBlocked, true);
	assert.deepEqual(await model.prepareConversation(), { sessionId: f.session.sessionId, threadId: 'A' });
	await model.send('Continue');
	assert.equal(f.starts.length, 1);
	assert.equal(f.starts[0].threadId, 'A');
});

test('Ash Chat can continue a directoryless conversation using the shared composer model', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	using contextKeys = new ContextKeyService();
	const mode = AgentWindowModeContext.bindTo(contextKeys);
	const session = copySession(f.session, { workspace: null });
	const active = { session, threadId: 'A' };
	using model = new ChatWidgetModel({ selection: { kind: 'session', active } }, f.chat, f.sessions, f.prompts, f.models, f.execution, f.configuration, f.storage, f.commands, contextKeys);
	await model.initialize();

	mode.set('code');
	assert.notEqual(model.inputState.inputBlocked, true);
	mode.set('chat');
	assert.notEqual(model.inputState.inputBlocked, true);
	await model.send('Continue');
	assert.equal(f.starts.length, 1);
});

test('voice source preparation materializes the model selected immediately beforehand', async () => {
	const f = fixture('Code'); using resources = f.resources; await f.model.initialize();
	const selected = { provider: 'provider', model: 'chosen' };
	f.models.listModelCatalog = async () => [{ model: selected, displayName: 'Chosen model', longContext: false }];
	const workspace = { type: 'local' as const, root: '/workspace' };
	let draft = { untitledSessionId: 'voice-draft', title: 'New Chat', model: undefined as typeof selected | undefined, modelSelectionKind: 'manual' as const, modelDefaults: { workspace: codeConversationWorkspaceKey(workspace) ?? null }, agent: undefined, workspace, projectId: 'project' };
	const materializedModels: (typeof selected | undefined)[] = [];
	const sessionService = {
		sendRequest: submitTestTurn(f.routedChat),
		onDidChange: Event.None,
		get untitledSessions() { return [draft]; }, get activeUntitledSession() { return draft; },
		setUntitledSessionModel: (_id: string, model: typeof selected) => { draft = { ...draft, model }; },
		materializeUntitledSession: async () => { materializedModels.push(draft.model); return { session: copySession(f.session, { model: draft.model }), threadId: 'A' }; },
		promoteUntitledSession: () => { },
	} as unknown as ISessionsManagementService;
	using model = new ChatWidgetModel({ selection: { kind: 'untitled', session: draft } }, f.chat, sessionService, f.prompts, f.models, f.executionSettings, resources.add(new TestConfigurationService()), f.storage, f.commands, f.contextKeys);
	await model.initialize();
	const selecting = model.selectModel(selected);
	const preparing = model.prepareConversation();
	const [, prepared] = await Promise.all([selecting, preparing]);
	assert.deepEqual(prepared, { sessionId: 'session', threadId: 'A' });
	assert.deepEqual(materializedModels, [selected]); assert.deepEqual(model.selectedModel, selected);
});

for (const kind of ['Code', 'Cowork'] as const) {
	for (const failed of [false, true]) {
		test(`${kind} late subscribe ${failed ? 'error' : 'snapshot'} cannot roll back a newer read or hide its owner offer`, async () => {
			const pending = new DeferredPromise<ThreadSubscription>(); const f = fixture(kind, () => pending.p, true); using resources = f.resources;
			const newer = snapshot('A', 3, true);
			const current: ThreadRead = { ...newer, thread: { ...newer.thread, turns: newer.thread.turns.map(turn => ({ ...turn, turnId: 'next-turn' })) } };
			f.threadApi.read = async () => current;
			const offer = { ...approval('new-request'), turnId: 'next-turn' }; f.offers.fire(offer);
			f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: 3, update: { type: 'committed', event: { type: 'interactionRequested', interaction: offer.interaction } } });
			await waitFor(() => f.model.thread?.sequence === 3);
			assert.equal(f.model.inputState.interaction?.requestId, 'new-request');
			if (failed) await pending.error(new Error('Late initial subscribe failed')); else await pending.complete({ ...snapshot('A', 1, true), updates: [] });
			await f.model.initialize();
			assert.equal(f.model.thread?.sequence, 3); assert.equal(f.model.thread?.turns.at(-1)?.turnId, 'next-turn');
			assert.equal(f.model.inputState.interaction?.requestId, 'new-request'); assert.equal(f.model.state, 'ready'); assert.equal(f.model.error, undefined);
		});
	}
}

for (const kind of ['Code'] as const) {
	for (const argument of ['Private question', 'off']) {
		test(`${kind} captured server command lifetime blocks ${argument === 'off' ? 'default mutation' : 'consultation'} after input cancellation`, async () => {
			const f = fixture(kind); using resources = f.resources; await f.model.initialize();
			const answer = new DeferredPromise<AdvisorConfig | null>(); const started = new DeferredPromise<void>(); let mutations = 0;
			f.modelApi.readAdvisorDefault = () => { void started.complete(); return answer.p; };
			f.modelApi.setAdvisorDefault = async () => { mutations++; };
			const signal = new AbortController();
			const command = Reflect.apply((f.model as ChatWidgetModel).executeServerCommand, f.model, ['advisor', argument, signal.signal]).then(() => undefined, (error: unknown) => error);
			await started.p; signal.abort();
			await answer.complete({ model: { provider: 'provider', model: 'advisor' }, enabled: true, maxCalls: 3, maxOutputTokens: 2048 });
			assert.ok(isCancellationError(await command)); assert.equal(f.consults.length, 0); assert.equal(mutations, 0);
			assert.equal(f.model.threadId, 'A'); assert.equal(f.model.state, 'ready'); assert.equal(f.model.error, undefined);
		});
	}
}

test('Cowork keeps history without reading the conversation changes checkpoint', async () => {
	const f = fixture('Cowork');
	using resources = f.resources;
	let reads = 0;
	f.changeApi.summary = async () => {
		reads++;
		return { sequence: 1, revision: 'changes', statistics: { files: 3, additions: 4, deletions: 1 }, repositories: [], warnings: [] };
	};
	await f.model.initialize();
	assert.equal(f.model.thread?.threadId, 'A');
	await f.model.selectThread({ session: f.session, threadId: 'B' });
	assert.equal(f.model.thread?.threadId, 'B');
	assert.equal(reads, 0);
	assert.equal(f.model.inputState.changes, undefined);
	assert.equal(f.model.inputState.changesScope, undefined);
});

{
	const kind = 'Code';
	for (const failed of [false, true]) test(`${kind} checkpoint summary retires immediately on undo and rejects a delayed ${failed ? 'error' : 'result'}`, async () => {
		const f = fixture(kind); using resources = f.resources; await f.model.initialize();
		await waitFor(() => f.model.inputState.changesRevision === 'initial');
		assert.deepEqual(f.session.changesSummary?.get(), f.model.inputState.changes);
		const reads: DeferredPromise<Awaited<ReturnType<ChatService['readThreadChanges']>>>[] = [];
		f.chat.readThreadChanges = () => { const read = new DeferredPromise<Awaited<ReturnType<ChatService['readThreadChanges']>>>(); reads.push(read); return read.p; };
		let sequence = 2;
		f.threadApi.read = async ({ threadId }) => snapshot(threadId, sequence);
		f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: 2, update: { type: 'committed', event: { type: 'turnCompleted', turnId: 'turn-A' } } });
		await waitFor(() => reads.length === 1);
		sequence = 3;
		f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: 3, update: { type: 'committed', event: { type: 'threadHistoryMoved' } } });
		assert.equal(f.model.inputState.changes, undefined);
		assert.equal(f.model.inputState.changesRevision, undefined);
		assert.equal(f.session.changesSummary?.get(), undefined);
		let staleResultShown = false;
		let staleErrorShown = false;
		resources.add(f.model.onDidChange(() => {
			staleResultShown ||= f.model.inputState.changesRevision === 'old';
			staleErrorShown ||= f.model.inputState.changesError !== undefined;
		}));
		await waitFor(() => f.model.thread?.sequence === 3);
		// Code coalesces summary reads. Settle the invalidated read before
		// waiting for its replacement, while checking that it never becomes visible.
		assert.equal(reads.length, 1);
		if (failed) await reads[0]!.error(new Error('Old summary failure'));
		else await reads[0]!.complete({ sequence: 2, revision: 'old', statistics: { files: 30, additions: 100, deletions: 1 }, repositories: [], warnings: [] });
		await waitFor(() => reads.length === 2);
		assert.equal(f.model.inputState.changes, undefined);
		assert.equal(f.model.inputState.changesError, undefined);
		await reads[1]!.complete({ sequence: 3, revision: 'undone', statistics: { files: 0, additions: 0, deletions: 0 }, repositories: [], warnings: [] });
		await waitFor(() => f.model.inputState.changesRevision === 'undone');
		assert.deepEqual(f.model.inputState.changes, { files: 0, additions: 0, deletions: 0 });
		assert.equal(f.model.inputState.changesScope, 'conversation');
		assert.equal(f.model.inputState.changesRevision, 'undone');
		assert.deepEqual(f.session.changesSummary?.get(), { files: 0, additions: 0, deletions: 0 });
		assert.equal(staleResultShown, false);
		assert.equal(staleErrorShown, false);
	});
	test(`${kind} summary cannot cross A-B-A navigation and failures do not show zero`, async () => {
		const f = fixture(kind); using resources = f.resources; await f.model.initialize();
		const pending = new DeferredPromise<Awaited<ReturnType<ChatService['readThreadChanges']>>>();
		f.chat.readThreadChanges = () => pending.p;
		await f.model.selectThread({ session: f.session, threadId: 'B' });
		f.chat.readThreadChanges = async () => { throw new Error('Capture unavailable'); };
		await f.model.selectThread({ session: f.session, threadId: 'A' });
		await waitFor(() => !!f.model.inputState.changesError);
		await pending.complete({ sequence: 1, revision: 'old-B', statistics: { files: 2, additions: 2, deletions: 2 }, repositories: [], warnings: [] });
		await turnTask();
		assert.equal(f.model.inputState.changes, undefined);
		assert.equal(f.model.inputState.changesRevision, undefined);
		assert.ok(f.model.inputState.changesError);
		assert.equal(f.model.error, undefined);
	});
}

for (const steering of ['afterOutput', 'early', 'contextOnly'] as const) test(`editing an accepted request excludes ${steering} steering`, async () => {
	const f = fixture('Code'); using resources = f.resources;
	const read = snapshot('A', 8, true);
	const turn = read.thread.turns[0];
	const image = { contentDigest: 'sha256:' + 'a'.repeat(64), mediaType: 'png' as const, encodedBytes: 128, width: 8, height: 8 };
	const audio = { contentDigest: 'sha256:' + 'b'.repeat(64), mediaType: 'wav' as const, encodedBytes: 256, durationMs: 100 };
	const items: typeof turn.items = [
		{ type: 'userContext', clientId: 'original-command', itemId: 'context', turnId: turn.turnId, name: 'Original file', content: 'Accepted snapshot' },
		{ type: 'userImageAttachment', clientId: 'original-command', itemId: 'image', turnId: turn.turnId, attachment: image },
		{ type: 'userAudioAttachment', clientId: 'original-command', itemId: 'audio', turnId: turn.turnId, attachment: audio },
		{ type: 'userMessage', clientId: 'original-command', itemId: 'original-input', turnId: turn.turnId, text: 'Original' },
		{ type: 'userMessage', clientId: 'original-command', itemId: 'following-input', turnId: turn.turnId, text: 'Following original text' },
		...(steering === 'afterOutput' ? [{ type: 'agentMessage' as const, itemId: 'reply', turnId: turn.turnId, text: 'Answer' }] : []),
		{ type: 'userContext', clientId: 'steering-command', itemId: 'steer-context', turnId: turn.turnId, name: 'Later context', content: 'Must not replay' },
		...(steering !== 'contextOnly' ? [
			{ type: 'userImage' as const, clientId: 'steering-command', itemId: 'steer-image', turnId: turn.turnId, url: 'https://example.test/later.png' },
			{ type: 'userImageAttachment' as const, clientId: 'steering-command', itemId: 'steer-attachment', turnId: turn.turnId, attachment: image },
			{ type: 'userAudioAttachment' as const, clientId: 'steering-command', itemId: 'steer-audio', turnId: turn.turnId, attachment: audio },
		] : []),
		...(steering !== 'contextOnly' ? [{ type: 'userMessage' as const, clientId: 'steering-command', itemId: 'steer', turnId: turn.turnId, text: 'Later steer' }] : []),
	];
	f.threadApi.read = async () => ({ ...read, thread: { ...read.thread, turns: [{ ...turn, items }] } });
	const rewrites: unknown[] = [];
	f.threadApi.rewrite = async options => { rewrites.push(options); return { sessionId: options.sessionId, threadId: 'edited' }; };
	assert.deepEqual(await f.chat.rewriteRequest({ sessionId: 'session', threadId: 'A', turnId: turn.turnId, itemId: 'original-input', text: 'Edited\nrequest', commandId: 'same-edit', contexts: [{ name: 'New file', content: 'New snapshot' }] }), { sessionId: 'session', threadId: 'edited' });
	assert.deepEqual(rewrites, [{
		sessionId: 'session', threadId: 'A', beforeTurnId: turn.turnId, commandId: 'same-edit', title: read.thread.title, input: [
			{ type: 'context', name: 'Original file', content: 'Accepted snapshot' },
			{ type: 'imageAttachment', attachment: image }, { type: 'audioAttachment', attachment: audio },
			{ type: 'context', name: 'New file', content: 'New snapshot' }, { type: 'text', text: 'Edited\nrequest' },
			{ type: 'text', text: 'Following original text' },
		]
	}]);
	await assert.rejects(f.chat.rewriteRequest({ sessionId: 'session', threadId: 'A', turnId: turn.turnId, itemId: 'steer', text: 'Changed steering', commandId: 'invalid-edit' }), /no longer available/);
	const legacyItems = items.map(item => { const { clientId: _, ...legacy } = item as typeof item & { clientId?: string; }; return legacy; });
	f.threadApi.read = async () => ({ ...read, thread: { ...read.thread, turns: [{ ...turn, items: legacyItems }] } });
	await assert.rejects(f.chat.rewriteRequest({ sessionId: 'session', threadId: 'A', turnId: turn.turnId, itemId: 'original-input', text: 'Legacy', commandId: 'legacy-edit' }), /no longer available/);
	assert.equal(rewrites.length, 1);
});

test('Chat rewrites task prompts with the intended command interpretation', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	const read = snapshot('A', 8, true);
	const turn = read.thread.turns[0];
	const prompt = '/swarm Compare the two modules';
	const items: typeof turn.items = [{ type: 'userMessage', clientId: 'original', itemId: 'original-input', turnId: turn.turnId, text: prompt }];
	const rewrites: { text: string | undefined; interpretation: string | undefined; }[] = [];
	f.threadApi.rewrite = async options => {
		rewrites.push({ text: options.input.find(item => item.type === 'text')?.text, interpretation: options.commandInterpretation });
		return { sessionId: options.sessionId, threadId: 'edited' };
	};
	const request = { sessionId: 'session', threadId: 'A', turnId: turn.turnId, itemId: 'original-input', commandId: 'rewrite' };
	f.threadApi.read = async () => ({ ...read, thread: { ...read.thread, turns: [{ ...turn, status: 'completed', items }] } });
	await f.chat.rewriteRequest(request);
	await f.chat.rewriteRequest({ ...request, text: '/team Discuss this command', commandInterpretation: 'literal' });
	await f.chat.rewriteRequest({ ...request, text: '/plan Compare the options', commandInterpretation: 'literal' });
	assert.deepEqual(rewrites, [
		{ text: prompt, interpretation: 'accepted' },
		{ text: '/team Discuss this command', interpretation: 'literal' },
		{ text: '/plan Compare the options', interpretation: 'product' },
	]);
});

test('Chat preserves the composer cancellation signal through start, queue and steering domain dispatch', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	await f.model.initialize();
	const controller = new AbortController();
	const signals: (AbortSignal | undefined)[] = [];
	f.turnApi.start = async (_params, signal) => { signals.push(signal); return { turnId: 'started', sequence: 2 }; };
	f.turnApi.enqueue = async (params, signal) => { signals.push(signal); return { sessionId: params.sessionId, threadId: params.threadId, commandId: params.commandId, revision: 1, execution: 'agent', text: '', contextCount: 0, status: 'pending' }; };
	f.turnApi.steer = async (_params, signal) => { signals.push(signal); return { turnId: 'started', sequence: 2 }; };
	const options = { sessionId: 'session', threadId: 'A', text: 'Captured context', expectedSequence: 1, signal: controller.signal };
	await f.chat.startTurn(options);
	await f.chat.queueTurn(options);
	await f.chat.steerTurn({ ...options, turnId: 'started' });
	assert.deepEqual(signals, [controller.signal, controller.signal, controller.signal]);
});


for (const kind of ['Code', 'Cowork'] as const) {
	test(`${kind} organization adopts only its canonical draft identity and preserves composer choices without sending`, async () => {
		const f = fixture(kind); using resources = f.resources;
		await f.model.initialize();
		const draft = { untitledSessionId: 'organized', title: 'Unsent', model: undefined, modelSelectionKind: 'manual' as const, agent: undefined, workspace: { type: 'current' as const } };
		const materialized = observableValue<ReadonlyMap<string, { sessionId: string; threadId: string; }>>('test materialization', new Map());
		const sessions = { sendRequest: submitTestTurn(f.routedChat), onDidChange: Event.None, untitledSessions: [draft], getSessionReplacement: (id: string) => materialized.get().get(id) } as unknown as ISessionsManagementService;
		using configuration = new TestConfigurationService();
		using model = kind === 'Code'
			? new ChatWidgetModel({ selection: { kind: 'untitled', session: draft } }, f.chat, sessions, f.prompts, f.models, f.execution, configuration, f.storage, f.commands, f.contextKeys)
			: new AshChatModel({ kind: 'untitled', session: draft }, 'session', sessions, f.chat, f.prompts, f.models, f.execution, configuration, f.storage, f.commands, undefined, { onDidChangeModels: Event.None, getDefaultNewChatModel: () => undefined } as unknown as INativeChatModelPreferencesService);
		await model.initialize();

		model.selectApprovalMode('auto');
		const generation = model.composerGeneration;
		await assert.rejects(model.selectThread({ session: f.session, threadId: 'A' }), /another Session/);
		materialized.set(new Map([[draft.untitledSessionId, { sessionId: f.session.sessionId, threadId: 'A' }]]));
		await model.selectThread({ session: f.session, threadId: 'A' });
		assert.equal(model.sessionId, f.session.sessionId);
		assert.equal(model.composerGeneration, generation);

		assert.equal(model.inputState.approvalMode, 'auto');
		assert.equal(f.starts.length, 0, 'Giving a chat a durable identity must never start a Turn');
		await model.send('Send after organizing');
		assert.equal(f.starts.length, 1);
		assert.equal(f.starts[0]!.threadId, 'A', 'The first send must reuse the organized chat');
	});
}

test('Code submits an approval at the committed sequence while the transcript snapshot is still loading', async () => {
	const f = fixture('Code', undefined, true);
	using resources = f.resources;
	await f.model.initialize();
	const refresh = new DeferredPromise<ThreadRead>();
	f.threadApi.read = () => refresh.p;
	const offer = approval('newly-committed');
	f.updates.fire({ sessionId: 'session', threadId: 'A', durableSequence: 3, update: { type: 'committed', event: { type: 'interactionRequested', interaction: offer.interaction } } });
	f.offers.fire(offer);
	assert.equal(f.model.thread?.sequence, 1);
	assert.equal(f.model.inputState.interaction?.requestId, offer.interaction.requestId);
	const submitted: Parameters<IAgentTurnService['resolveInteraction']>[0][] = [];
	f.turnApi.resolveInteraction = async params => { submitted.push(params); return { sequence: 4 }; };
	const resolving = f.model.resolveInteraction({ type: 'approval', response: { decision: 'approveOnce' } }, offer.interaction.requestId);
	try {
		assert.equal(submitted[0]?.requestId, offer.interaction.requestId);
		assert.equal(submitted[0]?.expectedSequence, 3);
	} finally {
		await refresh.complete(snapshot('A', 4));
		await resolving;
	}
});

for (const kind of ['Code', 'Cowork'] as const) {
	test(`${kind} submits approval through the scoped Chat facade and retires replaced offers`, async () => {
		const f = fixture(kind, undefined, true, true); using resources = f.resources;
		await f.model.initialize();
		const resolved: unknown[] = [];
		f.turnApi.resolveInteraction = async params => { resolved.push(params); return { sequence: 2 }; };
		let emitted: AgentInteractionOffer | undefined;
		resources.add(f.routedChat.onDidChangeInteractionOffer(event => { emitted = event.offer; }));
		f.offers.fire(approval('pdf-read'));
		const offered = f.routedChat.getInteractionOffer('session', 'A');
		assert.equal(offered, emitted);
		assert.equal(offered, f.routedChat.getInteractionOffer('session', 'A'));
		await f.model.resolveInteraction({ type: 'approval', response: { decision: 'approveOnce' } });
		assert.equal(resolved.length, 1, 'The real model must submit the approval through the facade');
		assert.equal((resolved[0] as { requestId: string; }).requestId, 'pdf-read');
		f.offers.fire(approval('replacement'));
		assert.notEqual(f.routedChat.getInteractionOffer('session', 'A'), offered);
		assert.equal(f.routedChat.getInteractionOffer('session', 'A'), emitted);
		f.reconnect();
		assert.equal(f.routedChat.getInteractionOffer('session', 'A'), undefined);
	});
}

for (const kind of ['Code'] as const) {
	test(`${kind} advisor command preserves budgets across model changes and Off`, async () => {
		const f = fixture(kind); using resources = f.resources; await f.model.initialize();
		const old: AdvisorConfig = { model: { provider: 'test', model: 'old' }, enabled: true, maxCalls: 7, maxOutputTokens: 8192, reasoningEffort: 'high' };
		let saved: AdvisorConfig | null = old;
		f.modelApi.readAdvisorDefault = async () => saved;
		f.modelApi.setAdvisorDefault = async ({ advisor }) => { saved = advisor; };
		f.models.listAdvisorModels = async () => [{ model: { provider: 'test', model: 'next' }, displayName: 'Next', longContext: null, supportedReasoningEfforts: [{ effort: 'medium', description: 'Medium' }] }];
		await (f.model as ChatWidgetModel).executeServerCommand('advisor', 'test/next');
		assert.deepEqual(saved, { model: { provider: 'test', model: 'next' }, enabled: true, maxCalls: 7, maxOutputTokens: 8192, reasoningEffort: undefined });
		await (f.model as ChatWidgetModel).executeServerCommand('advisor', 'off');
		assert.deepEqual(saved, { model: { provider: 'test', model: 'next' }, enabled: false, maxCalls: 7, maxOutputTokens: 8192, reasoningEffort: undefined });
		await (f.model as ChatWidgetModel).executeServerCommand('advisor', 'clear');
		assert.equal(saved, null);
	});
}


for (const kind of ['Code', 'Cowork'] as const) {
	for (const queue of [ChatRequestQueueKind.Queued, ChatRequestQueueKind.Steering]) {
		test(`${kind} explicit ${queue} preserves its intent and context in the existing dispatcher`, async () => {
			const f = fixture(kind, undefined, true);
			using resources = f.resources;
			await f.model.initialize();
			await f.model.send('Before note After', undefined, [{ name: 'note', content: 'Captured context', reference: { start: 7, end: 11 } }], { queue });
			assert.equal(f.starts.length, 0);
			assert.equal(f.queues.length, queue === ChatRequestQueueKind.Queued ? 1 : 0);
			assert.equal(f.steers.length, queue === ChatRequestQueueKind.Steering ? 1 : 0);
			assert.deepEqual((f.queues[0] ?? f.steers[0]).input, [{ type: 'text', text: 'Before ' }, { type: 'context', name: 'note', content: 'Captured context' }, { type: 'text', text: ' After' }]);
		});
		test(`${kind} idle explicit ${queue} starts a normal request`, async () => {
			const f = fixture(kind);
			using resources = f.resources;
			await f.model.initialize();
			await f.model.send('First message', undefined, undefined, { queue });
			assert.equal(f.starts.length, 1);
			assert.equal(f.queues.length + f.steers.length, 0);
		});
	}
	test(`${kind} explicit steering preserves the active task command`, async () => {
		const f = fixture(kind, async threadId => {
			const value = snapshot(threadId, 1, true);
			return { ...value, thread: { ...value.thread, turns: value.thread.turns.map(turn => ({ ...turn, execution: 'plan' as const })) }, updates: [] };
		}, true);
		using resources = f.resources;
		await f.model.initialize();
		await assert.rejects(f.model.send('Changed approach', undefined, undefined, { queue: ChatRequestQueueKind.Steering }), /different task command, Skill or task type/);
		assert.equal(f.starts.length + f.queues.length + f.steers.length, 0);
	});
	test(`${kind} special task kinds queue automatic input and reject explicit steering`, async () => {
		const f = fixture(kind, async threadId => {
			const value = snapshot(threadId, 1, true);
			return { ...value, thread: { ...value.thread, turns: value.thread.turns.map(turn => ({ ...turn, kind: 'advisor' as const })) }, updates: [] };
		}, true);
		using resources = f.resources;
		await f.model.initialize();
		await assert.rejects(f.model.send('Cannot steer advisor', undefined, undefined, { queue: ChatRequestQueueKind.Steering }), /different task command, Skill or task type/);
		assert.equal(f.steers.length + f.queues.length, 0);
		await f.model.send('Next task');
		assert.equal(f.queues.length, 1);
		assert.equal(f.steers.length, 0);
	});
}

for (const kind of ['Code', 'Cowork'] as const) {
	test(`${kind} can stop an existing request after disabling AI without permitting another send`, async () => {
		const f = fixture(kind, undefined, true);
		using resources = f.resources;
		await f.model.initialize();
		let interrupted = 0;
		f.turnApi.interrupt = async params => { assert.equal(params.turnId, 'turn-A'); interrupted++; return { sequence: 2 }; };
		await f.configuration.write(JSON.stringify({ [ChatAIDisabledSettingId]: true }));
		await assert.rejects(f.model.send('Blocked new work'), /AI features are disabled/);
		await f.model.interrupt();
		assert.equal(interrupted, 1);
	});
}

test('Sleeping Chat steers ordinary replies without changing the preference or an explicit queue', async () => {
	const f = fixture('Cowork', async threadId => {
		const value = snapshot(threadId, 1, true);
		const base = value.thread.turns[0];
		const turn = {
			...base, status: 'running' as const, reasoningEffort: 'persistent' as const, startedToolCallIds: ['sleep'],
			items: [{
				type: 'toolCall' as const, itemId: 'wait', turnId: base.turnId, toolCallId: 'sleep', name: 'sleep', argumentsJson: '{"duration_ms":20000}',
				binding: { registryGeneration: 1, definitionDigest: 'fixture', sourceChain: [{ type: 'extension' as const, id: 'sleep' }], caller: { type: 'direct' as const } },
			}],
		};
		return { ...value, thread: { ...value.thread, turns: [turn] }, updates: [] };
	}, true);
	using resources = f.resources;
	await f.model.initialize();
	assert.ok(f.model instanceof AshChatModel);
	f.model.queueRepliesByDefault = true;
	assert.equal(f.model.inputState.persistent?.kind, 'sleeping');
	await f.model.send('Wake now');
	assert.equal(f.steers.length, 1);
	assert.equal(f.queues.length, 0);
	assert.equal(f.model.queueRepliesByDefault, true);
	await f.model.send('Later', undefined, undefined, { queue: ChatRequestQueueKind.Queued });
	assert.equal(f.queues.length, 1);
});

test('Chat changes the default for future follow-ups without changing an explicit queue choice', async () => {
	const f = fixture('Cowork', undefined, true);
	using resources = f.resources;
	await f.model.initialize();
	assert.ok(f.model instanceof AshChatModel);
	assert.equal(f.model.inputState.steerTurnId, 'turn-A');
	f.model.queueRepliesByDefault = true;
	await f.model.send('Later');
	assert.equal(f.queues.length, 1);
	assert.equal(f.steers.length, 0);
	f.model.queueRepliesByDefault = false;
	await f.model.send('Now');
	assert.equal(f.steers.length, 1);
	await f.model.send('Also later', undefined, undefined, { queue: ChatRequestQueueKind.Queued });
	assert.equal(f.queues.length, 2);
});

test('Steering a queued message preserves its revision and attachments without interrupting or resubmitting the turn', async () => {
	const f = fixture('Code', undefined, true);
	using resources = f.resources;
	const calls: unknown[] = [];
	const target = { sessionId: 'session', threadId: 'A', commandId: 'queued', expectedRevision: 7 };
	f.turnApi.editQueued = async (value, action) => {
		calls.push(['edit', value, action]);
		return { ...target, revision: 8, execution: 'agent', status: 'pending', text: 'Original', contextCount: 2 };
	};
	f.turnApi.interrupt = async value => { calls.push(['interrupt', value]); return { sequence: 5 }; };
	await f.chat.steerPendingRequest(target, 'turn-A');
	assert.deepEqual(calls, [['edit', target, { type: 'send', turnId: 'turn-A' }]]);
	assert.equal(f.starts.length + f.queues.length + f.steers.length, 0);
});

for (const racedCompletion of [false, true]) test(`Immediate queue send promotes the original durable message before stopping only the captured turn (completion race ${racedCompletion})`, async () => {
	const f = fixture('Code', undefined, true);
	using resources = f.resources;
	const calls: unknown[] = [];
	f.threadApi.read = async threadId => snapshot(threadId.threadId, 4, true);
	const target = { sessionId: 'session', threadId: 'A', commandId: 'queued', expectedRevision: 7 };
	const message = { ...target, revision: 8, execution: 'agent' as const, status: 'pending' as const, text: 'Original', contextCount: 2 };
	f.turnApi.editQueued = async (value, action) => { calls.push(['edit', value, action]); return message; };
	f.turnApi.interrupt = async value => {
		calls.push(['interrupt', value]);
		if (racedCompletion) {
			f.threadApi.read = async params => {
				const current = snapshot(params.threadId, 5, true);
				return { ...current, thread: { ...current.thread, turns: current.thread.turns.map(turn => ({ ...turn, turnId: 'successor' })) } };
			};
			throw new Error('Captured turn finished');
		}
		return { sequence: 5 };
	};
	await f.chat.sendPendingRequestImmediately(target);
	assert.deepEqual(calls[0], ['edit', target, { type: 'send' }]);
	assert.equal(calls.length, 2);
	const interrupt = (calls[1] as [string, { turnId: string; expectedSequence: number; }])[1];
	assert.equal(interrupt.turnId, 'turn-A');
	assert.equal(interrupt.expectedSequence, 4);
	assert.equal(f.starts.length + f.queues.length + f.steers.length, 0);
});

test('An immediate-send queue conflict never interrupts work or fabricates a new enqueue identity', async () => {
	const f = fixture('Code', undefined, true);
	using resources = f.resources;
	let interrupted = false;
	f.turnApi.editQueued = async () => { throw new Error('Revision conflict'); };
	f.turnApi.interrupt = async () => { interrupted = true; return { sequence: 2 }; };
	await assert.rejects(f.chat.sendPendingRequestImmediately({ sessionId: 'session', threadId: 'A', commandId: 'stale', expectedRevision: 1 }), /Revision conflict/);
	assert.equal(interrupted, false);
	assert.equal(f.queues.length, 0);
});


test('Cancelling a queue editor restores already admitted input after AI is disabled while new submissions stay blocked', async () => {
	const f = fixture('Code');
	using resources = f.resources;
	const target = { sessionId: 'session', threadId: 'A', commandId: 'paused', expectedRevision: 3 };
	const calls: unknown[] = [];
	f.turnApi.editQueued = async (value, action) => {
		calls.push([value, action]);
		return { ...value, revision: 4, status: 'pending', execution: 'agent', text: 'Already queued', contextCount: 1 };
	};
	await f.configuration.write(JSON.stringify({ [ChatAIDisabledSettingId]: true }));
	await f.chat.resumePendingRequest(target);
	await assert.rejects(f.chat.startTurn({ sessionId: 'session', threadId: 'A', expectedSequence: 1, text: 'New work' }), /AI features are disabled/);
	assert.deepEqual(calls, [[target, { type: 'resume' }]]);
});


for (const kind of ['Code', 'Cowork'] as const) test(`${kind} submits a task command without a mode field and queues it during active work`, async () => {
	for (const running of [false, true]) {
		const f = fixture(kind, undefined, running);
		using resources = f.resources;
		await f.model.initialize();
		await f.model.send('/plan Inspect task.ts', undefined, undefined, running ? { queue: ChatRequestQueueKind.Steering } : undefined);
		const requests = running ? f.queues : f.starts;
		assert.equal(requests.length, 1);
		assert.deepEqual(requests[0].input, [{ type: 'text', text: '/plan Inspect task.ts' }]);
		assert.ok(!('mode' in requests[0]));
		assert.equal(requests[0].commandInterpretation, undefined);
		assert.equal(f.steers.length, 0);
	}
});

test('Code workflows start a new turn after active work', async () => {
	for (const name of ['init', 'team']) {
		const f = fixture('Code', undefined, true);
		using resources = f.resources;
		await f.model.initialize();
		await f.model.executeServerCommand(name, 'Synthetic arguments');
		assert.equal(f.starts.length, 0);
		assert.equal(f.steers.length, 0);
		assert.equal(f.queues.length, 1);
		assert.deepEqual(f.queues[0]!.input, [{ type: 'text', text: `/${name} Synthetic arguments` }]);
	}
});

test('Cowork submits slash text literally for start and queue', async () => {
	for (const route of ['start', 'queue'] as const) {
		const f = fixture('Cowork', undefined, route === 'queue');
		using resources = f.resources;
		await f.model.initialize();
		assert.deepEqual(f.model.inputState.slashCommands, []);
		await f.model.send('/team Keep this as a message', undefined, undefined, route === 'queue' ? { queue: ChatRequestQueueKind.Queued } : undefined);
		const request = route === 'start' ? f.starts[0]! : f.queues[0]!;
		assert.equal(request.commandInterpretation, 'literal');
		assert.deepEqual(request.input, [{ type: 'text', text: '/team Keep this as a message' }]);
		assert.equal(f.compacts.length, 0);
		assert.equal(f.consults.length, 0);
	}
});

test('Cowork shared command adapter treats Code commands as literal messages', async () => {
	const f = fixture('Cowork');
	using resources = f.resources;
	await f.model.initialize();
	await f.model.executeServerCommand('compact', 'keep this text');
	assert.deepEqual(f.starts[0]!.input, [{ type: 'text', text: '/compact keep this text' }]);
	assert.equal(f.starts[0]!.commandInterpretation, 'literal');
	assert.equal(f.compacts.length, 0);
});

for (const kind of ['Code', 'Cowork'] as const) {
	test(`${kind} retains its history policy for subscription and refresh`, async () => {
		const f = fixture(kind);
		using resources = f.resources;
		await f.model.initialize();
		await f.model.send('Refresh after acknowledgement');
		const history = kind === 'Code' ? { type: 'latest', turnLimit: 20, previewToolResults: true } : undefined;
		assert.deepEqual(f.historyRequests, [history, history]);
	});
}


for (const kind of ['Code', 'Cowork'] as const) test(`${kind} publishes refreshed model choices while skill discovery is pending`, async () => {
	const f = fixture(kind);
	using resources = f.resources;
	await f.model.initialize();
	const skills = new DeferredPromise<readonly IAgentSkill[]>();
	const entry = { model: { provider: 'test', model: 'current' }, displayName: 'Current', longContext: null };
	f.prompts.findAgentSkills = () => skills.p;
	f.models.listModelCatalog = async () => [entry];
	try {
		f.reconnect();
		await waitFor(() => f.model.inputState.models.some(choice => choice.model.model === entry.model.model));
		assert.equal(f.model.inputState.skillSelectorsLoading, true);
	} finally {
		await skills.complete([]);
	}
	await waitFor(() => !f.model.inputState.skillSelectorsLoading);
});

for (const kind of ['Code', 'Cowork'] as const) test(`${kind} retains Skill catalog loading until the newest owned read settles`, async () => {
	using skillsChanged = new Emitter<void>();
	const first = new DeferredPromise<readonly IAgentSkill[]>();
	const second = new DeferredPromise<readonly IAgentSkill[]>();
	let reads = 0;
	const prompts = { onDidChangeSkills: skillsChanged.event, findAgentSkills: () => ++reads === 1 ? first.p : second.p } as unknown as IPromptsService;
	const f = fixture(kind, undefined, false, false, prompts);
	using resources = f.resources;
	const initialization = f.model.initialize();
	assert.equal(f.model.inputState.skillSelectorsLoading, true);
	skillsChanged.fire();
	assert.equal(reads, 2);
	await first.complete([]);
	await initialization;
	assert.equal(f.model.inputState.skillSelectorsLoading, true, 'an older read cannot finish the replacement catalog read');
	const ready = new Promise<void>(resolve => resources.add(f.model.onDidChange(() => {
		if (!f.model.inputState.skillSelectorsLoading) resolve();
	})));
	await second.complete([]);
	await ready;
	assert.equal(f.model.inputState.skillSelectorsLoading, false);
});
