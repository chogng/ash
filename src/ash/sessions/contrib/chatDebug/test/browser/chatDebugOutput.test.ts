import { testSessionPanes } from '../../../../test/browser/testSessionPanes.js';
import { createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import '../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { observableValue, type IReader } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { TextModel } from '../../../../../editor/common/model/textModel.js';
import { createLanguageFeatureRequest } from '../../../../../editor/common/languages.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { createCodeEditorServices } from '../../../../../editor/test/browser/testCodeEditor.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IOutputService, OUTPUT_VIEW_ID } from '../../../../../workbench/services/output/common/output.js';
import { IChatDebugService } from '../../../../../workbench/contrib/chat/common/chatDebugService.js';
import type { AgentTraceDiagnosticEvent, AgentTraceEvent, AgentTracePage } from '../../../../../workbench/contrib/chat/common/chatDebugEvents.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { SessionsViewSelection } from '../../../../../workbench/services/sessions/browser/visibleSessions.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../../../workbench/services/sessions/common/chatWorkspace.js';
import { AgentWindowModeContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ChatDebugOutput } from '../../browser/chatDebugOutput.js';

function selection(sessionId: string): SessionsViewSelection {
	return { kind: 'session', active: { session: createSession({ sessionId, title: sessionId, status: 'active', nextApprovalMode: 'manual', chats: [{ threadId: 'root', status: 'active', origin: { type: 'root' } }] }), threadId: 'root' } } as SessionsViewSelection;
}

function record(sequence: number, type: string, extra: Record<string, unknown> = {}): AgentTraceEvent {
	return { eventId: `event-${sequence}`, sequence, recordedAt: sequence, event: { type, threadId: 'root', turnId: 'turn', ...extra } };
}

function setup(resources: DisposableStore) {
	const parent = workbenchInstantiationService(resources);
	const owner = resources.add(parent.createChild());
	const active = observableValue<SessionsViewSelection | undefined>('selection', selection('first'));
	const chat = observableValue<SessionsViewSelection | undefined>('chat', selection('chat'));
	const visibility = resources.add(new Emitter<{ id: string; visible: boolean; }>());
	let visible = true;
	const commands: { id: string; args: readonly unknown[]; }[] = [];
	resources.add(CommandsRegistry.register('workbench.action.chat.openAgentDebugPanelForSession', (_accessor, ...args) => { commands.push({ id: 'workbench.action.chat.openAgentDebugPanelForSession', args }); }));
	owner.registerInstance(ISessionsService, {
		...testSessionPanes({ grid: (reader?: IReader) => ({ activeSelection: active.read(reader), visibleSelections: [] }), compact: (reader?: IReader) => chat.read(reader) }),

	} as unknown as ISessionsService);
	owner.registerInstance(IViewsService, { onDidChangeViewVisibility: visibility.event, isViewVisible: () => visible } as unknown as IViewsService);
	const events = [record(1, 'turnStarted'), record(2, 'itemCompleted', { item: { type: 'agentMessage', text: 'message body stays in Trace' } }), record(3, 'itemCompleted', { item: { type: 'toolCall', name: 'shell-command', arguments: 'private tool arguments' } }), record(4, 'itemCompleted', { item: { type: 'toolResult', toolCallId: 'call', text: 'private tool result', isError: true } }), record(5, 'turnCompleted')];
	const diagnostics: AgentTraceDiagnosticEvent[] = [{ eventId: 'attempt', sequence: 1, recordedAt: 1, threadId: 'root', turnId: 'turn', event: { type: 'modelAttemptStarted', attemptId: 'attempt-1' } }];
	const reads: { sessionId: string; after: Readonly<Record<string, number>>; }[] = [];
	const diagnosticReads: number[] = [];
	let readOverride: ((sessionId: string) => Promise<AgentTracePage>) | undefined;
	owner.registerInstance(IChatDebugService, {
		_serviceBrand: undefined,
		onDidChangeAvailableSessionResources: Event.None,
		getAvailableSessionResources: () => [], getHistoricalSessionTitle: () => undefined,
		readSession: async sessionId => ({ sessionId, access: 'workspace' as const, title: 'Catalog fixture', status: 'active', manager: { status: 'idle', statusChangedAtUnixMs: 0 }, threads: [{ threadId: 'root', title: 'Root', status: 'active' }] }),
		exportWireLog: async () => { throw new Error('Fixture must not export Wire capture'); },
		startWireLog: async () => { throw new Error('Fixture must not start Wire capture'); },
		stopWireLog: async () => { },
		readWireLog: async () => { throw new Error('Fixture has no Wire capture'); },
		refreshAvailableSessions: async () => { },
		readTrace: async (sessionId, after) => {
			reads.push({ sessionId, after: { ...after } });
			return readOverride ? readOverride(sessionId) : { trace: { formatVersion: 3, sessionId, historyPrefixes: [], threads: [{ threadId: 'root', events: events.filter(record => record.sequence > (after.root ?? 0)) }] }, cursors: { root: events.at(-1)?.sequence ?? 0 }, hasMore: false };
		},
		readTraceDiagnostics: async (_sessionId, after) => {
			diagnosticReads.push(after);
			return { diagnostics: { formatVersion: 2, captureId: 'capture', recordingStatus: 'recording', droppedRecords: 0, pendingRecords: 0, events: diagnostics.filter(record => record.sequence > after) }, cursor: diagnostics.at(-1)?.sequence ?? 0, hasMore: false };
		},
		readTracePayload: async () => { throw new Error('Output must not acquire request or response bodies'); },
		readTraceGraph: async () => { throw new Error('Output must not acquire the execution graph'); },
	});
	const services = createCodeEditorServices(resources, owner);
	const reader = resources.add(services.createInstance(ChatDebugOutput));
	const output = services.get(IOutputService);
	return {
		reader, output, services, active, chat, events, diagnostics, reads, diagnosticReads, commands,
		setVisible(value: boolean) { visible = value; visibility.fire({ id: OUTPUT_VIEW_ID, visible }); },
		overrideRead(read: typeof readOverride) { readOverride = read; },
	};
}

async function waitFor(ready: () => boolean): Promise<void> {
	const deadline = Date.now() + 2000;
	while (!ready()) { assert.ok(Date.now() < deadline, 'Agent output did not reach the expected state'); await new Promise<void>(resolve => setTimeout(resolve, 0)); }
}

test('Agent Output reads bounded execution summaries and opens exact saved events without loading bodies', async () => {
	using resources = new DisposableStore();
	const fixture = setup(resources);
	await waitFor(() => fixture.output.getChannel('agent')!.getText().includes('Model attempt started'));
	const channel = fixture.output.getChannel('agent')!;
	assert.equal(channel.label, 'Agent');
	assert.match(channel.getText(), /^Session: first \(first\)/);
	assert.deepEqual(channel.entries.map(entry => [entry.category, entry.severity]), [[undefined, 'log'], ['agent', 'information'], ['tool', 'information'], ['tool', 'error'], ['agent', 'information'], ['model', 'information']]);
	assert.doesNotMatch(channel.getText(), /private tool|message body/);
	const model = await channel.loadModel();
	assert.ok(model instanceof TextModel);
	const token = CancellationToken.None;
	const request = { ...createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: channel.uri };
	const providers = fixture.services.get(ILanguageFeaturesService).linkProvider.all(model);
	const links = (await Promise.all(providers.map(provider => provider.provideLinks(request.model, token)))).flatMap(result => result?.links ?? []);
	const target = links.find(link => link.url?.toString().includes('eventId=event-4'));
	assert.ok(target);
	await fixture.services.get(IOpenerService).open(URI.parse(target.url!.toString()), { fromUserGesture: true });
	assert.deepEqual(fixture.commands, [{ id: 'workbench.action.chat.openAgentDebugPanelForSession', args: [{ sessionId: 'first', threadId: 'root', turnId: 'turn', eventId: 'event-4' }] }]);
});

test('clearing Agent Output preserves durable facts and read positions while newer events keep arriving', async () => {
	using resources = new DisposableStore();
	const fixture = setup(resources);
	await waitFor(() => fixture.diagnosticReads.length === 1 && fixture.output.getChannel('agent')!.getText().includes('Model attempt started'));
	const channel = fixture.output.getChannel('agent')!;
	channel.clear();
	fixture.events.push(record(6, 'turnStarted'));
	fixture.setVisible(false);
	fixture.setVisible(true);
	await waitFor(() => channel.entries.length === 1);
	assert.deepEqual(channel.entries.map(entry => [entry.category, entry.severity]), [['agent', 'information']]);
	assert.deepEqual(fixture.reads.at(-1), { sessionId: 'first', after: { root: 5 } });
	assert.equal(fixture.diagnosticReads.at(-1), 1);
	assert.equal(fixture.events.length, 6);
	fixture.reader.dispose();
	assert.equal(fixture.output.getChannel('agent'), undefined);
});

test('Agent Output follows the active mode and clears the previous session on drafts', () => {
	using resources = new DisposableStore();
	using chatHost = CommandsRegistry.register(SHOW_ASH_CHAT_COMMAND, () => { });
	const fixture = setup(resources);
	const channel = fixture.output.getChannel('agent')!;
	const mode = AgentWindowModeContext.bindTo(fixture.services.get(IContextKeyService));
	mode.set('chat');
	assert.match(channel.getText(), /ash-agent-trace:\/chat/);
	mode.set('code');
	assert.match(channel.getText(), /ash-agent-trace:\/first/);
	assert.doesNotMatch(channel.getText(), /ash-agent-trace:\/chat/);
	mode.set('chat');
	fixture.chat.set(undefined, undefined);
	assert.equal(channel.getText(), 'Select an Agent session to show its output.\n');
	assert.equal(fixture.output.getChannel('agent'), channel);
});

test('changing sessions never selects or reveals a background Agent channel', async () => {
	using resources = new DisposableStore();
	const fixture = setup(resources);
	using other = fixture.output.createChannel({ id: 'other', label: 'Other' });
	fixture.output.selectChannel('other');
	using listener = fixture.output.onDidRequestShowChannel(() => assert.fail('unrequested reveal'));
	fixture.active.set(selection('second'), undefined);
	await new Promise<void>(resolve => setTimeout(resolve, 10));
	assert.equal(fixture.output.activeChannel, other);
	assert.equal(fixture.reads.length, 0);
	fixture.output.selectChannel('agent');
	await waitFor(() => fixture.reads.length > 0);
	assert.equal(fixture.reads[0].sessionId, 'second');
});

for (const change of ['switch', 'hide'] as const) {
	test(`Agent Output ignores in-flight history after a session ${change}`, async () => {
		using resources = new DisposableStore();
		const fixture = setup(resources);
		let finish!: (page: AgentTracePage) => void;
		fixture.overrideRead(() => new Promise(resolve => { finish = resolve; }));
		await waitFor(() => !!finish);
		const channel = fixture.output.getChannel('agent')!;
		fixture.overrideRead(undefined);
		if (change === 'hide') {
			fixture.setVisible(false);
		} else {
			fixture.active.set(selection('second'), undefined);
			assert.match(channel.getText(), /ash-agent-trace:\/second/);
			await waitFor(() => fixture.reads.at(-1)?.sessionId === 'second');
			assert.deepEqual(fixture.reads.at(-1)?.after, {});
		}
		finish({ trace: { formatVersion: 3, sessionId: 'first', historyPrefixes: [], threads: [{ threadId: 'root', events: [record(100, 'turnFailed')] }] }, cursors: { root: 100 }, hasMore: false });
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.doesNotMatch(channel.getText(), /Turn failed/);
		const reads = fixture.reads.length;
		fixture.reader.dispose();
		fixture.setVisible(true);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(fixture.reads.length, reads);
	});
}

test('clear during an outstanding history read consumes its cursor without restoring the cleared snapshot', async () => {
	using resources = new DisposableStore();
	const fixture = setup(resources);
	let finish!: (page: AgentTracePage) => void;
	fixture.overrideRead(() => new Promise(resolve => { finish = resolve; }));
	await waitFor(() => !!finish);
	const channel = fixture.output.getChannel('agent')!;
	channel.clear();
	finish({ trace: { formatVersion: 3, sessionId: 'first', historyPrefixes: [], threads: [{ threadId: 'root', events: fixture.events }] }, cursors: { root: 5 }, hasMore: false });
	await waitFor(() => fixture.diagnosticReads.length === 1);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(channel.getText(), '');
	fixture.overrideRead(undefined);
	fixture.events.push(record(6, 'turnCompleted'));
	fixture.setVisible(false);
	fixture.setVisible(true);
	await waitFor(() => channel.entries.length > 0);
	assert.equal(channel.entries.length, 1);
	assert.match(channel.getText(), /eventId=event-6/);
});
