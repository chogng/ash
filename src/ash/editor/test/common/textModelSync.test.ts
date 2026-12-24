import { CancellationTokenSource, CancellationToken } from '../../../base/common/cancellation.js';
import { strict as assert } from 'node:assert';
import { test } from 'mocha';
import { Emitter, type Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { createLanguageCompletionInvokeContext, type LanguageCompletionRequest, CompletionItemKind, LANGUAGE_COMPLETION_LANE, type LanguageCompletionWorker } from '../../common/languages.js';
import { LanguageCompletionProviderRegistry } from '../../common/languageFeatureRegistry.js';
import { LanguageCompletionProviderWorker, LanguageCompletionService } from '../../contrib/suggest/browser/suggest.js';
import { languageCompletionWireCodec, createLanguageWordCompletionProvider } from '../../common/services/editorWebWorker.js';
import { LanguageRequestStatus, type LanguageWorkerRequest } from '../../common/model/languageRequestCoordinator.js';
import { Position } from '../../common/core/position.js';
import { Range } from '../../common/core/range.js';
import { TextModel } from '../../common/model/textModel.js';
import { type TextModelChange } from '../../common/core/textChange.js';
import { WebWorkerRemoteError, type WebWorkerClientPort } from '../../../base/common/worker/webWorker.js';
import { WorkerTextModelSyncClient, WorkerTextModelSyncServer } from '../../common/services/textModelSync/textModelSync.impl.js';

test('Completion service crosses a structured-clone worker boundary', async () => {
	const text = 'console\nconst connection = con';
	using model = new TextModel(text);
	using localRegistry = new LanguageCompletionProviderRegistry();
	using remoteRegistry = new LanguageCompletionProviderRegistry();
	using remoteRegistration = remoteRegistry.register(createLanguageWordCompletionProvider());
	const [clientPort, serverPort] = createPortPair();
	using server = new WorkerTextModelSyncServer(
		serverPort,
		languageCompletionWireCodec,
		new LanguageCompletionProviderWorker(model, remoteRegistry),
	);
	using service = new LanguageCompletionService(model, localRegistry, {
		workerFactory: () => new WorkerTextModelSyncClient(clientPort, languageCompletionWireCodec),
	});
	const line = 'const connection = con';
	const position = new Position((1) + 1, (line.length) + 1);

	const outcome = await service.request('typescript', position, createLanguageCompletionInvokeContext());

	assert.equal(outcome.status, LanguageRequestStatus.Applied);
	const result = service.results.result!.value;
	assert.deepEqual(result.suggestions.map(item => item.label), ['connection', 'console', 'const']);
	assert.equal(result.suggestions.every(item => item.providerId === 'language.word'), true);
	assert.equal(result.position instanceof Position, true);
	assert.equal(result.suggestions[0]!.range instanceof Range, true);
	assert.deepEqual(result.suggestions[0]!.range, Range.fromPositions(
		new Position((1) + 1, (line.length - 3) + 1),
		position,
	));
});

test('Completion wire synchronizes model changes and then references the mirror', async () => {
	using model = new TextModel('alpha al');
	using localRegistry = new LanguageCompletionProviderRegistry();
	using remoteRegistry = new LanguageCompletionProviderRegistry();
	using remoteRegistration = remoteRegistry.register(createLanguageWordCompletionProvider());
	const [clientPort, serverPort] = createPortPair();
	using server = new WorkerTextModelSyncServer(
		serverPort,
		languageCompletionWireCodec,
		new LanguageCompletionProviderWorker(model, remoteRegistry),
	);
	using service = new LanguageCompletionService(model, localRegistry, {
		workerFactory: () => new WorkerTextModelSyncClient(clientPort, languageCompletionWireCodec),
	});
	const firstPosition = new Position((0) + 1, (model.getText().length) + 1);
	assert.equal((await service.request('plaintext', firstPosition, createLanguageCompletionInvokeContext())).status, LanguageRequestStatus.Applied);

	model.applyEdits([{
		range: Range.fromPositions(firstPosition),
		text: 'p',
	}]);
	const secondPosition = new Position((0) + 1, (model.getText().length) + 1);
	assert.equal((await service.request('plaintext', secondPosition, createLanguageCompletionInvokeContext())).status, LanguageRequestStatus.Applied);

	assert.deepEqual(service.results.result!.value.suggestions.map(item => item.label), ['alpha']);
	const messages = clientPort.sentMessages as WireMessage[];
	assert.deepEqual(messages.map(message => message.kind), ['request', 'sync', 'request']);
	assert.equal(messages[0]!.snapshot?.kind, 'full');
	assert.equal(messages[0]!.snapshot?.text, 'alpha al');
	assert.equal(messages[1]!.previousVersion, 1);
	assert.deepEqual(messages[1]!.changes, [{ rangeOffset: 8, rangeLength: 0, text: 'p' }]);
	assert.equal(messages[2]!.snapshot?.kind, 'reference');
	assert.equal('text' in messages[2]!.snapshot!, false);
});

test('A skipped model version makes the next wire request send a full snapshot', async () => {
	using model = new TextModel('alpha al');
	using registry = new LanguageCompletionProviderRegistry();
	using registration = registry.register(createLanguageWordCompletionProvider());
	const [clientPort, serverPort] = createPortPair();
	using server = new WorkerTextModelSyncServer(
		serverPort,
		languageCompletionWireCodec,
		new LanguageCompletionProviderWorker(model, registry),
	);
	using client = new WorkerTextModelSyncClient(clientPort, languageCompletionWireCodec);
	await client.run(request(model, 1), CancellationToken.None);
	let skipped: TextModelChange | undefined;
	using listener = model.onDidChangeContent(change => { skipped = change; });
	model.applyEdits([{ range: Range.fromPositions(new Position((0) + 1, (8) + 1)), text: 'p' }]);
	model.applyEdits([{ range: Range.fromPositions(new Position((0) + 1, (9) + 1)), text: 'h' }]);

	client.synchronizeModel(skipped!);
	await client.run(request(model, 2), CancellationToken.None);

	const messages = clientPort.sentMessages as WireMessage[];
	assert.deepEqual(messages.map(message => message.kind), ['request', 'request']);
	assert.equal(messages[1]!.snapshot?.kind, 'full');
	assert.equal(messages[1]!.snapshot?.text, 'alpha alph');
});

test('Cancelling a computation preserves the synchronized document for the next request', async () => {
	const [clientPort, serverPort] = createPortPair();
	let startRequest!: () => void;
	const started = new Promise<void>(resolve => {
		startRequest = resolve;
	});
	let observeAbort!: () => void;
	const aborted = new Promise<void>(resolve => {
		observeAbort = resolve;
	});
	const worker = new TestCompletionWorker(async (request, token) => {
		if (request.requestId === 2) {
			assert.equal(request.snapshot.getText(), 'value!');
			return { position: request.payload.position, suggestions: [], incomplete: false };
		}
		startRequest();
		await new Promise<void>((_resolve, reject) => {
			token.onCancellationRequested(() => {
				observeAbort();
				reject(new Error('remote cancelled'));
			});
		});
		throw new Error('unreachable');
	});
	using server = new WorkerTextModelSyncServer(serverPort, languageCompletionWireCodec, worker);
	using client = new WorkerTextModelSyncClient(clientPort, languageCompletionWireCodec);
	using model = new TextModel('value');
	const controller = new CancellationTokenSource();
	const promise = client.run(request(model, 1), controller.token);
	await started;

	using listener = model.onDidChangeContent(change => client.synchronizeModel(change));
	controller.cancel();
	model.applyEdits([{ range: new Range(1, 6, 1, 6), text: '!' }]);

	await assert.rejects(promise, error => error instanceof Error && error.name === 'AbortError');
	await aborted;
	await client.run(request(model, 2), CancellationToken.None);
	const messages = clientPort.sentMessages as WireMessage[];
	assert.deepEqual(messages.map(message => message.kind), ['request', 'cancel', 'sync', 'request']);
	assert.equal(messages[0]!.snapshot?.kind, 'full');
	assert.equal(messages[3]!.snapshot?.kind, 'reference');
});

test('Remote failures and invalid DTO results reject in the client realm', async () => {
	await assertRemoteFailure(
		new TestCompletionWorker(async () => {
			throw new TypeError('provider host exploded');
		}),
		error => error instanceof WebWorkerRemoteError &&
			error.remoteName === 'TypeError' &&
			error.message === 'provider host exploded',
	);
	await assertRemoteFailure(
		new TestCompletionWorker(async request => ({
			position: request.payload.position,
			suggestions: [{
				providerId: 'broken',
				id: 'outside',
				label: 'outside',
				kind: CompletionItemKind.Text,
				range: Range.fromPositions(new Position((0) + 1, (0) + 1), new Position((0) + 1, (99) + 1)),
				insertText: 'outside',
			}],
			incomplete: false,
		})),
		error => error instanceof RangeError &&
			error.message.includes('outside its snapshot'),
	);
});

test('Completion service replaces a failed wire worker on the next request', async () => {
	using model = new TextModel('console con');
	using localRegistry = new LanguageCompletionProviderRegistry();
	using remoteRegistry = new LanguageCompletionProviderRegistry();
	using remoteRegistration = remoteRegistry.register(createLanguageWordCompletionProvider());
	using servers = new DisposableStore();
	let workerCount = 0;
	using service = new LanguageCompletionService(model, localRegistry, {
		workerFactory: () => {
			workerCount += 1;
			const [clientPort, serverPort] = createPortPair();
			const worker = workerCount === 1
				? new TestCompletionWorker(async () => {
					throw new Error('first worker failed');
				})
				: new LanguageCompletionProviderWorker(model, remoteRegistry);
			servers.add(new WorkerTextModelSyncServer(serverPort, languageCompletionWireCodec, worker));
			return new WorkerTextModelSyncClient(clientPort, languageCompletionWireCodec);
		},
	});
	const position = new Position((0) + 1, (model.getText().length) + 1);

	await assert.rejects(service.request('typescript', position, createLanguageCompletionInvokeContext()), /first worker failed/);
	const outcome = await service.request('typescript', position, createLanguageCompletionInvokeContext());

	assert.equal(outcome.status, LanguageRequestStatus.Applied);
	assert.equal(workerCount, 2);
	assert.deepEqual(service.results.result!.value.suggestions.map(item => item.label), ['console']);
});

test('Wire rejects inconsistent snapshots and unsupported protocol responses', async () => {
	const [requestPort, serverPort] = createPortPair();
	using requester = requestPort;
	const worker = new TestCompletionWorker(async () => {
		throw new Error('Malformed requests must not reach the worker');
	});
	using server = new WorkerTextModelSyncServer(serverPort, languageCompletionWireCodec, worker);
	const response = nextMessage(requester);
	requester.send({
		protocol: 'ash.text-model',
		version: 1,
		kind: 'request',
		requestId: 1,
		lane: LANGUAGE_COMPLETION_LANE,
		snapshot: { kind: 'full', version: 1, length: 99, lineCount: 1, text: 'x' },
		payload: {},
	});

	assert.match((await response as WireFailure).error.message, /length does not match/);

	const [clientPort, peerPort] = createPortPair();
	using peer = peerPort;
	using client = new WorkerTextModelSyncClient(clientPort, languageCompletionWireCodec);
	using model = new TextModel('value');
	const pending = client.run(request(model, 1), CancellationToken.None);
	peerPort.send({
		protocol: 'ash.text-model',
		version: 2,
		kind: 'result',
		requestId: 1,
		result: {},
	});

	await assert.rejects(pending, /Unsupported worker protocol version/);
});

test('Invalid incremental synchronization drops the mirror and poisons its client', async () => {
	using model = new TextModel('alpha al');
	using registry = new LanguageCompletionProviderRegistry();
	using registration = registry.register(createLanguageWordCompletionProvider());
	const [clientPort, serverPort] = createPortPair();
	using server = new WorkerTextModelSyncServer(
		serverPort,
		languageCompletionWireCodec,
		new LanguageCompletionProviderWorker(model, registry),
	);
	using client = new WorkerTextModelSyncClient(clientPort, languageCompletionWireCodec);
	await client.run(request(model, 1), CancellationToken.None);

	clientPort.send({
		protocol: 'ash.text-model',
		version: 1,
		kind: 'sync',
		previousVersion: 1,
		modelVersion: 2,
		eol: '\n',
		changes: [{ rangeOffset: 99, rangeLength: 0, text: '!' }],
	});
	await new Promise<void>(resolve => setImmediate(resolve));

	assert.throws(
		() => client.run(request(model, 2), CancellationToken.None),
		/inside the mirror/,
	);
});

test('Wire ports fail pending requests and validate service factory options', async () => {
	const [clientPort, peerPort] = createPortPair();
	using unusedPeer = peerPort;
	using client = new WorkerTextModelSyncClient(clientPort, languageCompletionWireCodec);
	using model = new TextModel('value');
	const pending = client.run(request(model, 1), CancellationToken.None);

	clientPort.fail(new Error('worker process crashed'));

	await assert.rejects(pending, /worker process crashed/);
	assert.throws(() => client.run(request(model, 2), CancellationToken.None), /worker process crashed/);
	using registry = new LanguageCompletionProviderRegistry();
	assert.throws(() => new LanguageCompletionService(model, registry, {
		workerFactory: () => client,
		onProviderError: () => undefined,
	}), /owns its provider error policy/);
});

async function assertRemoteFailure(worker: LanguageCompletionWorker, predicate: (error: unknown) => boolean): Promise<void> {
	const [clientPort, serverPort] = createPortPair();
	using server = new WorkerTextModelSyncServer(serverPort, languageCompletionWireCodec, worker);
	using client = new WorkerTextModelSyncClient(clientPort, languageCompletionWireCodec);
	using model = new TextModel('value');
	await assert.rejects(client.run(request(model, 1), CancellationToken.None), predicate);
}

function request(model: TextModel, requestId: number): LanguageWorkerRequest<typeof LANGUAGE_COMPLETION_LANE, LanguageCompletionRequest> {
	return Object.freeze({
		requestId,
		lane: LANGUAGE_COMPLETION_LANE,
		snapshot: model.createVersionedSnapshot(),
		payload: Object.freeze({
			languageId: 'typescript',
			position: new Position((0) + 1, (model.getText().length) + 1),
			context: createLanguageCompletionInvokeContext(),
		}),
	});
}

function createPortPair(): readonly [MemoryWirePort, MemoryWirePort] {
	const first = new MemoryWirePort();
	const second = new MemoryWirePort();
	first.connect(second);
	second.connect(first);
	return [first, second];
}

interface WireFailure {
	readonly error: {
		readonly message: string;
	};
}

interface WireMessage {
	readonly kind: string;
	readonly previousVersion?: number;
	readonly changes?: unknown;
	readonly snapshot?: {
		readonly kind: string;
		readonly text?: string;
	};
}

function nextMessage(port: MemoryWirePort): Promise<unknown> {
	return new Promise(resolve => {
		const listener = port.onMessage(message => {
			listener.dispose();
			resolve(message);
		});
	});
}

class MemoryWirePort extends Disposable implements WebWorkerClientPort {
	private readonly messageEmitter = this._register(new Emitter<unknown>());
	private readonly failureEmitter = this._register(new Emitter<unknown>());
	private peer: MemoryWirePort | undefined;

	readonly sentMessages: unknown[] = [];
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
		if (this.isDisposed || !this.peer) {
			throw new ReferenceError('Memory wire port is unavailable');
		}
		const peer = this.peer;
		const cloned = structuredClone(message);
		this.sentMessages.push(cloned);
		queueMicrotask(() => {
			if (!peer.isDisposed) peer.messageEmitter.fire(cloned);
		});
	}

	fail(error: unknown): void {
		this.failureEmitter.fire(error);
	}
}

class TestCompletionWorker extends Disposable implements LanguageCompletionWorker {
	constructor(private readonly runRequest: (request: LanguageWorkerRequest<typeof LANGUAGE_COMPLETION_LANE, LanguageCompletionRequest>, token: CancellationToken) => ReturnType<LanguageCompletionWorker['run']>) {
		super();
	}

	run(request: LanguageWorkerRequest<typeof LANGUAGE_COMPLETION_LANE, LanguageCompletionRequest>, token: CancellationToken): ReturnType<LanguageCompletionWorker['run']> {
		return this.runRequest(request, token);
	}
}
