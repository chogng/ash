import { mock } from 'node:test';
import { registerTestCodeEditorFeatures } from '../../../../../../test/fixtures/codeEditorFeatures.js';
import { after as afterCodeFeatures } from 'mocha';
import { CompletionTriggerKind } from '../../../common/languages.js';
import { LanguageCompletionProviderRegistry } from '../../../common/languageFeatureRegistry.js';
import { LanguageCompletionService } from '../../../contrib/suggest/browser/suggest.js';
import { WordBasedCompletionItemProvider, VersionedEditorWorkerClient } from '../../../browser/services/editorWorkerService.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Position } from '../../../common/core/position.js';
import { Range } from '../../../common/core/range.js';
import { TextModel } from '../../../common/model/textModel.js';
import { EditorWorker, editorWorkerWireCodec } from '../../../common/services/editorWebWorker.js';
import { EndOfLineSequence } from '../../../common/model.js';
import { WorkerTextModelSyncClient, WorkerTextModelSyncServer } from '../../../common/services/textModelSync/textModelSync.impl.js';
import { type WebWorkerClientPort } from '../../../../base/common/worker/webWorker.js';

test('worker wire preserves EOL-only edits after text minimization', async () => {
	using model = new TextModel('alpha');
	const [clientPort, serverPort] = createPortPair();
	using server = new WorkerTextModelSyncServer(serverPort, editorWorkerWireCodec, new EditorWorker());
	using client = new VersionedEditorWorkerClient(model, () => new WorkerTextModelSyncClient(clientPort, editorWorkerWireCodec));
	const result = await client.computeMoreMinimalEdits([{ range: model.getFullModelRange(), text: 'alpha', eol: EndOfLineSequence.CRLF }]);
	assert.deepEqual(result, [{ range: new Range(1, 1, 1, 1), text: '', eol: EndOfLineSequence.CRLF }]);
});

test('Editor worker client synchronizes model versions across the structured-clone boundary', async () => {
	const [clientPort, serverPort] = createPortPair();
	using server = new WorkerTextModelSyncServer(serverPort, editorWorkerWireCodec, new EditorWorker());
	using model = new TextModel('const value = true;');
	using client = new VersionedEditorWorkerClient(model, () => new WorkerTextModelSyncClient(clientPort, editorWorkerWireCodec));

	const first = await client.navigateValueSet(Range.fromPositions(new Position((0) + 1, (14) + 1)), true, /[A-Za-z]+/g);
	model.applyEdits([{ range: Range.fromPositions(new Position((0) + 1, (14) + 1), new Position((0) + 1, (18) + 1)), text: 'false' }]);
	assert.deepEqual(clientPort.sentMessages.map(message => message.kind), ['request']);
	const second = await client.navigateValueSet(Range.fromPositions(new Position((0) + 1, (14) + 1)), true, /[A-Za-z]+/g);

	assert.equal(first?.value, 'false');
	assert.equal(first?.range instanceof Range, true);
	assert.equal(second?.value, 'true');
	assert.deepEqual(clientPort.sentMessages.map(message => message.kind), ['request', 'sync', 'request']);
	assert.equal(clientPort.sentMessages[0]!.snapshot?.kind, 'full');
	assert.equal(clientPort.sentMessages[2]!.snapshot?.kind, 'reference');
});

function createPortPair(): readonly [MemoryWirePort, MemoryWirePort] {
	const first = new MemoryWirePort();
	const second = new MemoryWirePort();
	first.connect(second);
	second.connect(first);
	return [first, second];
}

interface WireMessage {
	readonly kind: string;
	readonly snapshot?: { readonly kind: string; };
}

class MemoryWirePort extends Disposable implements WebWorkerClientPort {
	private readonly messageEmitter = this._register(new Emitter<unknown>());
	private readonly failureEmitter = this._register(new Emitter<unknown>());
	private peer: MemoryWirePort | undefined;
	readonly sentMessages: WireMessage[] = [];
	readonly onMessage: Event<unknown> = this.messageEmitter.event;
	readonly onFailure: Event<unknown> = this.failureEmitter.event;

	constructor() {
		super();
		this._register(toDisposable(() => {
			this.peer = undefined;
		}));
	}

	connect(peer: MemoryWirePort): void {
		this.peer = peer;
	}

	send(message: unknown): void {
		this.assertNotDisposed();
		if (!this.peer) throw new ReferenceError('Memory editor worker port is disconnected');
		const peer = this.peer;
		const clone = structuredClone(message) as WireMessage;
		this.sentMessages.push(clone);
		queueMicrotask(() => {
			if (!peer.isDisposed) peer.messageEmitter.fire(clone);
		});
	}
}

test('formatting can run again after an overlapping response fails across the worker wire', async () => {
	using model = new TextModel('alpha');
	using servers = new DisposableStore();
	let starts = 0;
	using client = new VersionedEditorWorkerClient(model, () => {
		starts++;
		const [clientPort, serverPort] = createPortPair();
		servers.add(new WorkerTextModelSyncServer(serverPort, editorWorkerWireCodec, new EditorWorker()));
		return new WorkerTextModelSyncClient(clientPort, editorWorkerWireCodec);
	});
	await assert.rejects(client.computeMoreMinimalEdits([
		{ range: new Range(1, 1, 1, 4), text: 'ALP' },
		{ range: new Range(1, 3, 1, 6), text: 'PHA' },
	]), /must not overlap/);
	const edits = await client.computeMoreMinimalEdits([{ range: model.getFullModelRange(), text: 'ALPHA' }]);
	assert.deepEqual(edits, [{ range: model.getFullModelRange(), text: 'ALPHA' }]);
	assert.equal(starts, 2);
});

test('word completion shares the general editor worker and retains dynamic providers', async () => {
	using model = new TextModel('alpha alphabet\nal', { languageId: 'typescript' });
	const [clientPort, serverPort] = createPortPair();
	using server = new WorkerTextModelSyncServer(serverPort, editorWorkerWireCodec, new EditorWorker());
	using client = new VersionedEditorWorkerClient(model, () => new WorkerTextModelSyncClient(clientPort, editorWorkerWireCodec));
	using registry = new LanguageCompletionProviderRegistry();
	using completions = new LanguageCompletionService(model, registry, { providers: [new WordBasedCompletionItemProvider(client)] });
	await completions.request('typescript', new Position(2, 3), { triggerKind: CompletionTriggerKind.Invoke });
	assert.deepEqual(completions.results.result?.value.suggestions.map(item => item.label), ['alpha', 'alphabet']);
	using provider = registry.register({ id: 'test.dynamic', languageIds: ['typescript'], provideCompletionItems: () => undefined });
	assert.deepEqual(completions.providerCatalog.providers.map(provider => provider.id), ['language.word', 'test.dynamic']);
	model.setValue('alpine\nal');
	await completions.request('typescript', new Position(2, 3), { triggerKind: CompletionTriggerKind.Invoke });
	assert.deepEqual(completions.results.result?.value.suggestions.map(item => item.label), ['alpine']);
	assert.ok(clientPort.sentMessages.some(message => message.kind === 'sync'));
});

test('editor worker validates a batch against one snapshot index and skips empty results', () => {
	using model = new TextModel('😀\n\u200b');
	const source = model.createVersionedSnapshot();
	let reads = 0;
	const snapshot = { ...source, getText() { reads++; return source.getText(); } };
	const range = { start: { lineIndex: 1, columnIndex: 0 }, end: { lineIndex: 1, columnIndex: 1 } };
	const edits = Array(50).fill({ range, text: 'x' });
	const highlights = Array(50).fill({ range, character: '\u200b', kind: 'invisible' });
	editorWorkerWireCodec.decodeResult('unicodeHighlights', [], snapshot, undefined);
	assert.equal(reads, 0);
	editorWorkerWireCodec.decodeResult('unicodeHighlights', highlights, snapshot, undefined);
	editorWorkerWireCodec.decodeResult('minimalEdits', edits, snapshot, undefined);
	editorWorkerWireCodec.decodePayload('minimalEdits', { edits }, snapshot);
	assert.equal(reads, 3);
	assert.throws(() => editorWorkerWireCodec.decodeResult('minimalEdits', [...edits, {
		range: { ...range, end: { lineIndex: 1, columnIndex: 2 } }, text: 'x',
	}], snapshot, undefined), /outside its snapshot/);
});

test('editor worker transport rejects invalid edit coordinates and EOL before execution', () => {
	using model = new TextModel('text');
	const snapshot = model.createVersionedSnapshot();
	const range = { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 0, columnIndex: 4 } };
	assert.throws(() => editorWorkerWireCodec.decodePayload('minimalEdits', { edits: [{ range, text: '', eol: 2 }] }, snapshot), /EOL/);
	assert.throws(() => editorWorkerWireCodec.decodePayload('minimalEdits', { edits: [{ range: { ...range, end: { lineIndex: 1, columnIndex: 0 } }, text: '' }] }, snapshot), /outside its snapshot/);
	assert.throws(() => editorWorkerWireCodec.decodeResult('minimalEdits', [{ range: { ...range, start: { lineIndex: -1, columnIndex: 0 } }, text: '' }], snapshot, undefined), /non-negative safe integer/);
	assert.equal(model.getValue(), 'text');
});

const codeFeatures = registerTestCodeEditorFeatures();
afterCodeFeatures(() => codeFeatures.dispose());

test('the editor worker sends contiguous edits in order and drops a queued edit on disposal', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		const [port, peer] = createPortPair();
		using server = new WorkerTextModelSyncServer(peer, editorWorkerWireCodec, new EditorWorker());
		using model = new TextModel('true');
		using client = new VersionedEditorWorkerClient(model, () => new WorkerTextModelSyncClient(port, editorWorkerWireCodec));
		const run = () => client.navigateValueSet(Range.fromPositions(new Position(1, 1)), true, /[A-Za-z]+/g);
		const replace = (text: string) => model.applyEdits([{ range: model.getFullModelRange(), text }]);
		const sent = () => port.sentMessages.map(message => message.kind);
		assert.equal((await run())?.value, 'false');
		replace('false');
		replace('true');
		assert.deepEqual(sent(), ['request', 'sync']);
		mock.timers.tick(1);
		assert.deepEqual(sent(), ['request', 'sync', 'sync']);
		assert.equal((await run())?.value, 'false');
		assert.equal(port.sentMessages[3]!.snapshot?.kind, 'reference');
		replace('false');
		client.dispose();
		mock.timers.tick(1);
		assert.deepEqual(sent(), ['request', 'sync', 'sync', 'request']);
	} finally { mock.timers.reset(); }
});

test('an idle editor worker releases its mirror and resumes from the current full model', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		using resources = new DisposableStore();
		using model = new TextModel('true');
		const ports: MemoryWirePort[] = [];
		using client = new VersionedEditorWorkerClient(model, () => {
			const [port, peer] = createPortPair();
			ports.push(port);
			resources.add(new WorkerTextModelSyncServer(peer, editorWorkerWireCodec, new EditorWorker()));
			return new WorkerTextModelSyncClient(port, editorWorkerWireCodec);
		});
		const run = () => client.navigateValueSet(model.getFullModelRange(), true, /[A-Za-z]+/g);
		const pending = run();
		mock.timers.tick(600_000);
		assert.equal((await pending)?.value, 'false');
		mock.timers.tick(300_000);
		model.applyEdits([{ range: model.getFullModelRange(), text: 'false' }]);
		assert.equal((await run())?.value, 'true');
		assert.equal(ports.length, 2);
		assert.equal(ports[1]!.sentMessages[0]!.snapshot?.kind, 'full');
	} finally { mock.timers.reset(); }
});
