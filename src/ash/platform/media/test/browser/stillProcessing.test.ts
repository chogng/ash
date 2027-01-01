import assert from 'node:assert/strict';
import { test } from 'mocha';
import { byteChunkSize, byteSource, collectBytes } from '../../../../base/common/byteStream.js';
import { isRecord } from '../../../../base/common/types.js';
import { createDisconnectedExtensionHostApi } from '../../../extensions/browser/extensionHostApi.js';
import type { IExtensionHostApi, JsonValue } from '../../../extensions/common/extensionHostApi.js';
import { StillProcessingService } from '../../browser/stillProcessingService.js';
import type { StillRequest } from '../../common/stillProcessing.js';

const sha256 = 'a'.repeat(64);
const request: StillRequest = {
	width: 256, height: 128, source: {
		type: 'drawing', format: 'png', root: { kind: 'group', children: [] }, viewWidth: 128, viewHeight: 64,
		images: [{ id: 'first', sha256 }, { id: 'second', sha256 }],
	},
};

function fixture() {
	const log: string[] = [];
	const signal = new AbortController();
	let incarnation = 3;
	let enabled = true;
	const disconnected = createDisconnectedExtensionHostApi(async reason => { throw new Error(reason); });
	const host: IExtensionHostApi = {
		...disconnected,
		isAvailable: async () => enabled,
		list: async () => ({
			generation: 1, extensions: [{
				id: 'ash.media-processing', version: '1.0.0', packageDigest: 'digest', runtimeApiVersion: 1, lifecycle: 'ready',
				activationGeneration: 5, incarnation, failure: undefined, stderr: '', outputEvents: [],
				registrations: [
					{ kind: 'dataChannel', channelId: 'media.motion.v1', registrationId: 'film' },
					{ kind: 'dataChannel', channelId: 'media.still.v1', registrationId: 'still' },
				],
			}]
		}),
		invoke: async ({ registrationId, incarnation, payload }, cancellation): Promise<JsonValue> => {
			assert.equal(registrationId, 'still');
			assert.equal(incarnation, 3);
			assert.ok(isRecord(payload));
			log.push(String(payload.type));
			if (payload.type === 'begin') return { type: 'started', job: 'j' };
			assert.equal(payload.job, 'j');
			switch (payload.type) {
				case 'append': {
					const bytes = Buffer.from(String(payload.data), 'base64');
					assert.ok(bytes.length <= byteChunkSize);
					if (payload.name === 'scene') assert.deepEqual(JSON.parse(bytes.toString()), { version: 1, ...request });
					return { type: 'ok' };
				}
				case 'render': return { type: 'ok' };
				case 'poll': return { type: 'output', size: 3 };
				case 'read': return { type: 'chunk', data: 'AQID' };
				case 'release':
					assert.equal(cancellation?.aborted, false);
					return { type: 'ok' };
				default: throw new Error('Unexpected media command');
			}
		},
	};
	return { service: new StillProcessingService(host), signal, log, restart: () => ++incarnation, disable: () => enabled = false };
}

test('Still exports deduplicate by digest, stream and refuse output from a retired process', async () => {
	const { service, signal, log, restart } = fixture();
	let reads = 0;
	const output = await service.render(request, async hash => {
		reads++;
		assert.equal(hash, sha256);
		return byteSource(new Uint8Array(byteChunkSize + 1));
	}, signal.signal);
	assert.ok(output);
	try {
		assert.equal(reads, 1);
		assert.deepEqual(log, ['begin', 'append', 'append', 'append', 'render', 'poll']);
		restart();
		await assert.rejects(collectBytes(output), /disabled or restarted/);
	} finally { await output.dispose(); }
	assert.equal(log.at(-1), 'release');
});

test('Unavailable still capability leaves the browser path available without opening a job', async () => {
	const { service, signal, log, disable } = fixture();
	disable();
	assert.equal(await service.render(request, async () => assert.fail(), signal.signal), undefined);
	assert.deepEqual(log, []);
});

test('Missing and cancelled still inputs release the private job', async () => {
	for (const cancel of [false, true]) {
		const { service, signal, log } = fixture();
		await assert.rejects(service.render(request, async () => {
			if (cancel) signal.abort();
			else throw new Error('Missing image');
			return byteSource(Uint8Array.of(1));
		}, signal.signal), cancel ? /aborted/iu : /Missing image/);
		assert.deepEqual(log, ['begin', 'append', 'release']);
	}
});
