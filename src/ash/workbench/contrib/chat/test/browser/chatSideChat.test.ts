import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter } from '../../../../../base/common/event.js';
import { autorun, observableValue } from '../../../../../base/common/observable.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { URI } from '../../../../../base/common/uri.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IAgentThreadService } from '../../../../../platform/agentHost/common/agentService.js';
import { IChatService } from '../../../../services/chat/common/chatService.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { IChatWidgetService, type IChatWidget } from '../../browser/chat.js';
import { captureSideChatSelection } from '../../browser/chatSideChat.js';
import { ChatSideChatProvider } from '../../browser/chatSideChatProvider.js';
import { BtwSlashCommandContribution } from '../../browser/btwSlashCommand.js';
import { SideChatSlashCommandContribution } from '../../browser/sideChatSlashCommand.js';
import { IChatSideChatService, ChatSideChatService, type IChatSideChatOrigin, type IChatSideChatProvider } from '../../common/chatSideChatService.js';
import { IChatSlashCommandService, ChatSlashCommandService } from '../../common/participants/chatSlashCommands.js';
import { LocalChatSessionUri } from '../../common/model/chatUri.js';

function fixture(openToSide = false, commandInterpretation?: 'literal', defaultTaskCommand?: 'ask') {
	const lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const changed = lifetime.add(new Emitter<void>());
	const domNode = browserEnvironment.window.document.createElement('div');
	domNode.innerHTML = '<div class="ash-chat-transcript-viewport"><div class="ash-chat-transcript-content ash-chat-transcript"><p>Source selection</p></div><div class="toolbar">Selection toolbar</div></div><div class="outside">Unrelated editor</div>';
	browserEnvironment.window.document.body.append(domNode);
	const state = { isAutomaticModel: false, selectedModel: { provider: 'test', model: 'model' }, selectedReasoningEffort: 'high', approvalMode: 'manual' };
	const model = { commandInterpretation, composerGeneration: 1, onDidChange: changed.event, sessionId: 'session', threadId: 'source', thread: { origin: { type: 'root' }, turns: [{ turnId: 'turn-source', status: 'running' }] }, inputState: state, items: [] };
	const widget = { defaultTaskCommand, sessionId: 'session', threadId: 'source', visible: true, domNode, model, isTranscriptProgressActive: false } as unknown as IChatWidget;
	const widgets = [widget];
	const calls: { create: unknown[]; start: unknown[]; inline: unknown[]; navigate: unknown[]; } = { create: [], start: [], inline: [], navigate: [] };
	const threads = { canCreateSideChat: () => true, createSideChat: async (options: unknown) => { calls.create.push(options); return { sessionId: 'session', threadId: 'side' }; } };
	services.registerInstance(IAgentThreadService, threads as unknown as IAgentThreadService);
	services.registerInstance(IChatWidgetService, { getAllWidgets: () => widgets, onDidChangeWidgets: changed.event } as unknown as IChatWidgetService);
	const chat = {
		readThread: async () => ({ thread: { sequence: 4 } }),
		startTurn: async (options: unknown) => { calls.start.push(options); },
		askInline: async (options: unknown) => { calls.inline.push(options); return { sessionId: 'session', threadId: 'inline' }; },
	};
	services.registerInstance(IChatService, chat as unknown as IChatService);
	const navigation = {
		revision: 0,
		getActiveConversation: () => ({ sessionId: 'session', threadId: String((calls.navigate.at(-1) as string[] | undefined)?.at(-1) ?? 'source') }),
		getConversations: () => [{ sessionId: 'session', threadId: 'source', title: 'Source title' }],
		openConversation: async (...args: unknown[]) => { calls.navigate.push(args); },
		openSideConversation: openToSide ? async (...args: unknown[]) => { calls.navigate.push(['side', ...args]); } : undefined,
	};
	services.registerInstance(IChatSessionNavigationService, navigation as unknown as IChatSessionNavigationService);
	const sideChats = lifetime.add(new ChatSideChatService());
	const commands = lifetime.add(new ChatSlashCommandService());
	services.registerInstance(IChatSideChatService, sideChats);
	services.registerInstance(IChatSlashCommandService, commands);
	const provider = lifetime.add(services.createInstance(ChatSideChatProvider, (options: unknown) => chat.startTurn(options)));
	lifetime.add(services.createInstance(SideChatSlashCommandContribution));
	lifetime.add(services.createInstance(BtwSlashCommandContribution));
	return { commands, sideChats, provider, chat, widget, widgets, model, state, changed, threads, navigation, calls, resource: LocalChatSessionUri.forSession('session', 'source'), [Symbol.dispose]: () => { lifetime.dispose(); domNode.remove(); } };
}

test('/side submits to the captured source with its model and attachments', async () => {
	using f = fixture(false, undefined, 'ask');
	// Agents keeps a hidden Code widget alongside the visible Cowork widget for the same Thread.
	f.widgets.unshift({ ...f.widget, visible: false } as IChatWidget);
	assert.deepEqual(f.commands.getCommands().map(command => [command.command, command.aliases, command.executeDuringRequest]), [['side', [], true], ['btw', [], true]]);
	await assert.rejects(f.commands.executeCommand('side', '  ', f.resource), /Enter a question after \/side/);
	assert.equal(f.calls.create.length, 0);
	await f.commands.executeCommand('side', 'Question\nsecond line', f.resource, { attachedContext: [{ id: 'context', kind: 'context', name: 'frozen', resolve: async () => ({ name: 'frozen', content: 'captured bytes' }) }] });
	assert.deepEqual(f.calls.create.map(value => { const { commandId, ...options } = value as Record<string, unknown>; assert.equal(typeof commandId, 'string'); return options; }), [{ sessionId: 'session', threadId: 'source', sourceTurnId: 'turn-source', title: 'Side question: Question second line' }]);
	assert.equal(f.calls.start.length, 1);
	assert.deepEqual(f.calls.start[0], { sessionId: 'session', threadId: 'side', commandId: (f.calls.start[0] as { commandId: string; }).commandId, expectedSequence: 4, text: '/ask Question\nsecond line', model: f.state.selectedModel, reasoningEffort: 'high', approvalMode: 'manual', contexts: [{ name: 'frozen', content: 'captured bytes' }], signal: undefined });
	assert.deepEqual(f.calls.navigate, [['session', 'side']]);
	assert.equal(f.model.thread.turns[0].status, 'running');
});

test('/btw creates an inline follow-up without navigating, even when the source is running', async () => {
	using f = fixture(true);
	const revealed: string[] = [];
	Object.assign(f.widget, { showInlineFollowUp: (threadId: string) => revealed.push(threadId) });
	await assert.rejects(f.commands.executeCommand('btw', '', f.resource), /Enter a question after \/btw/);
	await f.commands.executeCommand('btw', 'Explain the output', f.resource);
	assert.deepEqual(f.calls.create, []);
	assert.deepEqual(f.calls.start, []);
	assert.deepEqual(f.calls.inline, [{
		sessionId: 'session', threadId: 'source', sourceTurnId: 'turn-source', text: 'Explain the output',
		model: f.state.selectedModel, reasoningEffort: 'high', approvalMode: 'manual', contexts: [], signal: undefined,
	}]);
	assert.deepEqual(f.calls.navigate, []);
	assert.deepEqual(revealed, ['inline']);
	assert.equal(f.model.thread.turns[0].status, 'running');
});

for (const commandInterpretation of [undefined, 'literal'] as const) {
	for (const command of [undefined, 'ask'] as const) {
		for (const query of ['/init', '/team synthetic task', '/debug Reproduce the failure']) {
			test(`Side Chat preserves ${commandInterpretation ?? 'product'} input semantics for ${command ?? 'plain'} ${query}`, async () => {
				using f = fixture(false, commandInterpretation, command);
				// A native Chat pane can present the same Code Thread as a retained hidden Code widget.
				f.widgets.unshift({ ...f.widget, visible: false, model: { ...f.model, commandInterpretation: commandInterpretation ? undefined : 'literal' } } as unknown as IChatWidget);
				await f.commands.executeCommand('side', query, f.resource, { attachedContext: [{ id: 'attachment', kind: 'context', name: 'frozen', resolve: async () => ({ name: 'frozen', content: 'attachment bytes' }) }] });
				const submission = f.calls.start[0] as Record<string, unknown>;
				const explicitTask = query.startsWith('/debug ');
				const codeWorkflow = !commandInterpretation && !explicitTask;
				assert.equal(submission.commandInterpretation, !explicitTask && !command ? commandInterpretation : undefined);
				assert.equal(submission.text, explicitTask || codeWorkflow || !command ? query : `/${command} ${query}`);
				assert.equal(submission.mode, undefined);
				assert.deepEqual(submission.contexts, [{ name: 'frozen', content: 'attachment bytes' }]);
				assert.deepEqual(f.calls.navigate, [['session', 'side']]);
			});
		}
	}
}

test('Side Chat retains literal semantics after a failed submission is retried', async () => {
	using f = fixture(false, 'literal');
	let attempts = 0;
	const start = f.chat.startTurn;
	f.chat.startTurn = async options => {
		await start(options);
		if (++attempts === 1) throw new Error('Synthetic admission failure');
	};
	await assert.rejects(f.commands.executeCommand('side', '/team synthetic task', f.resource), /Synthetic admission failure/);
	assert.deepEqual(f.calls.navigate, []);
	await f.commands.executeCommand('side', '/team synthetic task', f.resource);
	assert.deepEqual(f.calls.start.map(value => {
		const submission = value as Record<string, unknown>;
		return { text: submission.text, commandInterpretation: submission.commandInterpretation };
	}), Array.from({ length: 2 }, () => ({ text: '/team synthetic task', commandInterpretation: 'literal' })));
	assert.deepEqual(f.calls.navigate, [['session', 'side']]);
});

for (const retirement of ['abort', 'composer', 'hide'] as const) test(`Side Chat rejects ${retirement} while resolving literal input attachments`, async () => {
	using f = fixture(false, 'literal');
	const resolved = new DeferredPromise<{ name: string; content: string; }>();
	const abort = new AbortController();
	const operation = f.commands.executeCommand('side', '/init', f.resource, { signal: abort.signal, attachedContext: [{ id: 'pending', kind: 'context', name: 'pending', resolve: () => resolved.p }] });
	if (retirement === 'abort') abort.abort();
	if (retirement === 'composer') f.model.composerGeneration++;
	if (retirement === 'hide') Object.assign(f.widget, { visible: false });
	resolved.complete({ name: 'pending', content: 'frozen bytes' });
	await assert.rejects(operation, /Cancel/i);
	assert.deepEqual(f.calls.create, []);
	assert.deepEqual(f.calls.start, []);
	assert.deepEqual(f.calls.navigate, []);
});

test('Side Chat ignores another registered conversation and keeps its source policy', async () => {
	using f = fixture(false, 'literal');
	f.widgets.unshift({ ...f.widget, sessionId: 'other-host-session', model: { ...f.model, commandInterpretation: undefined } } as unknown as IChatWidget);
	await f.commands.executeCommand('side', '/init', f.resource);
	assert.equal((f.calls.create[0] as { sessionId: string; }).sessionId, 'session');
	assert.equal((f.calls.start[0] as { commandInterpretation: string; }).commandInterpretation, 'literal');
});

test('Side Chat respects the source host capability without creating or submitting a branch', async () => {
	using f = fixture(false, 'literal');
	f.threads.canCreateSideChat = () => false;
	assert.equal(f.sideChats.canAskInSideChat(f.resource), false);
	await assert.rejects(f.commands.executeCommand('side', '/init', f.resource), /Send a message/);
	assert.deepEqual(f.calls.create, []);
	assert.deepEqual(f.calls.start, []);
	assert.deepEqual(f.calls.navigate, []);
});

test('Side Chat uses the host’s side slot when available', async () => {
	using f = fixture(true);
	await f.commands.executeCommand('side', 'Side question', f.resource);
	assert.equal(f.calls.start.length, 1);
	assert.deepEqual(f.calls.navigate, [['side', 'session', 'side']]);
});

for (const openToSide of [true, false]) {
	test(`adding a selection opens a Side Chat draft through the ${openToSide ? 'side slot' : 'Chat view'} without sending`, async () => {
		using f = fixture(openToSide);
		const sourceDrafts: string[] = [];
		const sideDrafts: string[] = [];
		let focused = false;
		Object.assign(f.widget, { input: { appendToDraft: (text: string) => sourceDrafts.push(text) } });
		f.widgets.push({
			...f.widget,
			threadId: 'side',
			input: { ...f.widget.input, appendToDraft: text => { sideDrafts.push(text); } },
			focusInput: () => { focused = true; },
		});
		await f.sideChats.openSideChatWithSelection(f.resource, 'selected-turn', { text: 'First paragraph.\n\nSecond paragraph.' });
		const [{ commandId, ...branch }] = f.calls.create as Record<string, unknown>[];
		assert.equal(typeof commandId, 'string');
		assert.deepEqual(branch, { sessionId: 'session', threadId: 'source', sourceTurnId: 'selected-turn', title: 'Side Chat' });
		assert.deepEqual(f.calls.navigate, [openToSide ? ['side', 'session', 'side'] : ['session', 'side']]);
		assert.deepEqual(f.calls.start, []);
		assert.deepEqual(sourceDrafts, []);
		assert.deepEqual(sideDrafts, ['> First paragraph.\n>\n> Second paragraph.\n\n']);
		assert.equal(focused, true);
	});
}

test('adding a selection does not move focus or insert into another draft after navigation is superseded', async () => {
	using f = fixture(true);
	const created = new DeferredPromise<{ sessionId: string; threadId: string; }>();
	f.threads.createSideChat = async () => created.p;
	const operation = f.sideChats.openSideChatWithSelection(f.resource, 'selected-turn', { text: 'Captured selection' });
	f.navigation.revision++;
	created.complete({ sessionId: 'session', threadId: 'side' });
	await assert.rejects(operation, /Cancel/i);
	assert.deepEqual(f.calls.navigate, []);
	assert.deepEqual(f.calls.start, []);
});

test('Side Chat rejects stale source lifetimes after branch creation without submitting or navigating elsewhere', async () => {
	using f = fixture();
	const created = new DeferredPromise<{ sessionId: string; threadId: string; }>();
	f.threads.createSideChat = async () => created.p;
	const operation = f.commands.executeCommand('side', 'Captured source', f.resource);
	await Promise.resolve();
	Object.assign(f.widget, { threadId: 'successor' });
	created.complete({ sessionId: 'session', threadId: 'side' });
	await assert.rejects(operation, /Cancel/i);
	assert.deepEqual(f.calls.start, []);
	assert.deepEqual(f.calls.navigate, []);
});

test('Side Chat origin is read from the backend model, including on a restored branch', () => {
	using f = fixture();
	Object.assign(f.widget, { threadId: 'restored-side' });
	Object.assign(f.model, { thread: { origin: { type: 'sideChat', parentThreadId: 'source', sourceTurnId: 'turn-source', selection: 'original selection' }, turns: [] } });
	const resource = LocalChatSessionUri.forSession('session', 'restored-side');
	const origin = f.provider.observeSideChatOrigin(resource).get()!;
	assert.deepEqual(LocalChatSessionUri.parse(origin.sourceSessionResource), { sessionId: 'session', threadId: 'source' });
	assert.equal(origin.sourceTitle, 'Source title');
	assert.equal(origin.sourceTurnId, 'turn-source');
	assert.deepEqual(origin.selection, { text: 'original selection' });
});

function addSideChat(f: ReturnType<typeof fixture>, sourceTurnId: string): void {
	const source = f.widget.model!;
	f.widgets.push({
		...f.widget,
		threadId: 'side',
		model: {
			...source,
			thread: {
				...source.thread!,
				origin: {
					type: 'sideChat',
					parentThreadId: 'source',
					parentSequence: 4,
					sourceTurnId,
					contextThreadId: 'context',
					contextSequence: 1,
				},
			},
		},
	});
}

test('Side Chat return loads the source request from earlier history and reveals it', async () => {
	using f = fixture();
	const side = LocalChatSessionUri.forSession('session', 'side');
	addSideChat(f, 'older');
	const request = { id: 'older-request', type: 'userMessage', text: 'Original question', transient: false, requestSource: { sessionId: 'session', threadId: 'source', turnId: 'older', itemId: 'original' } };
	const revealed: string[] = [];
	let pages = 0;
	f.widget.reveal = item => { revealed.push(item.id); };
	Object.assign(f.model, {
		olderHistory: { loading: false },
		loadOlderHistory: async () => {
			pages++;
			f.model.thread.turns.unshift({ turnId: pages === 1 ? 'middle' : 'older', status: 'complete' });
			if (pages === 2) Object.assign(f.model, { items: [request] });
		},
	});

	await f.sideChats.revealSideChatSource(side);

	assert.deepEqual(f.calls.navigate, [['session', 'source']]);
	assert.equal(pages, 2);
	assert.deepEqual(revealed, [request.id]);
});

test('Side Chat return stops when source history makes no progress', async () => {
	using f = fixture();
	addSideChat(f, 'older');
	let pages = 0;
	Object.assign(f.model, {
		olderHistory: { loading: false },
		loadOlderHistory: async () => { pages++; },
	});
	f.widget.reveal = () => assert.fail('No source request was loaded');

	await f.sideChats.revealSideChatSource(LocalChatSessionUri.forSession('session', 'side'));

	assert.equal(pages, 1);
});

test('Side Chat selection accepts only text owned by its transcript, including Cowork', () => {
	using f = fixture();
	const document = f.widget.domNode.ownerDocument;
	const selection = document.getSelection()!;
	const range = document.createRange();
	range.selectNodeContents(f.widget.domNode.querySelector('p')!);
	selection.removeAllRanges(); selection.addRange(range);
	assert.deepEqual(captureSideChatSelection(f.widget), { text: 'Source selection' });
	f.widget.domNode.querySelector('p')!.parentElement!.classList.replace('ash-chat-transcript', 'ash-native-chat-transcript');
	assert.deepEqual(captureSideChatSelection(f.widget), { text: 'Source selection' });
	range.selectNodeContents(f.widget.domNode.querySelector('.toolbar')!);
	selection.removeAllRanges(); selection.addRange(range);
	assert.equal(captureSideChatSelection(f.widget), undefined);
	range.selectNodeContents(f.widget.domNode.querySelector('.outside')!);
	selection.removeAllRanges(); selection.addRange(range);
	assert.equal(captureSideChatSelection(f.widget), undefined);
	selection.removeAllRanges();
});

test('Side Chat provider disposal invalidates observed origins and retires the slash handler', async () => {
	using service = new ChatSideChatService();
	using commands = new ChatSlashCommandService();
	const origin = observableValue<IChatSideChatOrigin | undefined>('origin', { sourceSessionResource: URI.parse('test:source'), sourceTurnId: 'turn', sourceTitle: undefined });
	const provider: IChatSideChatProvider = { canAskInSideChat: () => true, openSideChatWithSelection: async () => { }, askInSideChat: async () => { }, observeSideChatOrigin: () => origin, revealSideChatSource: async () => { } };
	const registration = service.registerProvider(provider);
	assert.throws(() => service.registerProvider(provider), /already registered/);
	const observed: boolean[] = [];
	using reaction = autorun(reader => { observed.push(!!service.observeSideChatOrigin(URI.parse('test:side')).read(reader)); });
	assert.deepEqual(observed, [true]);
	registration.dispose();
	assert.deepEqual(observed, [true, false]);
	assert.equal(service.canAskInSideChat(URI.parse('test:source')), false);
	const command = commands.registerSlashCommand({ command: 'side', aliases: ['btw'], detail: 'Side question' }, async () => { });
	assert.throws(() => commands.registerSlashCommand({ command: 'btw', detail: 'Side question' }, async () => { }), /duplicate/);
	command.dispose();
	assert.equal(commands.getCommands().length, 0);
	for (const name of ['side', 'btw']) await assert.rejects(commands.executeCommand(name, 'question', URI.parse('test:source')), /Unknown client/);
});

test('Chat resources preserve both opaque IDs and reject malformed external resources', () => {
	const coordinates = { sessionId: 'session/%中文', threadId: 'thread/with spaces' };
	assert.deepEqual(LocalChatSessionUri.parse(LocalChatSessionUri.forSession(coordinates.sessionId, coordinates.threadId)), coordinates);
	for (const uri of ['test:/session/thread', 'ash-chat-session:/session/thread#fragment', 'ash-chat-session:/session', 'ash-chat-session:/session/', 'ash-chat-session://authority/session/thread']) assert.equal(LocalChatSessionUri.parse(URI.parse(uri)), undefined);
});
