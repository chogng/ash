import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { test } from 'mocha';
import { byteChunkSize, byteSource, collectBytes } from '../../../../base/common/byteStream.js';
import type { ExtensionHostFleetSnapshot, ExtensionHostRuntime } from '../../../extensions/common/extensionHostApi.js';
import { MediaBuffer } from '../../browser/mediaBuffer.js';
import { assembleMp4 } from '../../browser/mp4.js';
import { openMediaProcessor } from '../../browser/mediaProcessing.js';
import type { AvcTrack } from '../../common/mp4.js';

const video: AvcTrack = {
	width: 720, height: 480, frameRate: 30, sync: [1], sizes: [2, 1],
	description: Uint8Array.of(1, 66, 0, 31, 255, 225, 0), data: byteSource(Uint8Array.of(9, 8, 7)),
};

function snapshot(lifecycle: 'ready' | 'dormant'): ExtensionHostFleetSnapshot {
	const runtime: ExtensionHostRuntime = {
		id: 'ash.media-processing', version: '1.0.0', packageDigest: 'digest', runtimeApiVersion: 1, lifecycle,
		activationGeneration: 5, incarnation: lifecycle === 'ready' ? 2 : undefined, failure: undefined, stderr: '', outputEvents: [],
		registrations: lifecycle === 'ready' ? [
			{ kind: 'dataChannel', channelId: 'media.motion.v1', registrationId: 'render' },
		] : [],
	};
	return { generation: 1, extensions: [runtime] };
}

type Host = Parameters<typeof openMediaProcessor>[0];

async function browserCodecs() {
	const url = pathToFileURL('.build/media-processing/web/ash_media_processing.js');
	const bindings = await import(url.href) as typeof import('../../../../../../.build/media-processing/web/ash_media_processing.js');
	bindings.initSync({ module: await readFile(new URL('ash_media_processing_bg.wasm', url)) });
	return bindings;
}

test('Motion activates once and pins all requests to the same native extension', async () => {
	let state = snapshot('dormant');
	const host: Host = {
		isAvailable: async () => true,
		list: async () => state,
		activateByEvent: async request => {
			assert.deepEqual(request, { extensionId: 'ash.media-processing', activationGeneration: 5, event: { type: 'capability', capability: 'media.motion.v1' } });
			return state = snapshot('ready');
		},
		invoke: async request => {
			assert.equal(request.registrationId, 'render');
			assert.equal(request.activationGeneration, 5);
			assert.equal(request.incarnation, 2);
			assert.equal(request.operation, 'receiveData');
			return request.payload;
		},
	};
	const controller = new AbortController();
	const service = await openMediaProcessor(host, controller.signal);
	assert.equal(await service.isCurrent(), true);
	assert.deepEqual(await service.invoke({ type: 'begin' }), { type: 'begin' });
	state = { ...state, extensions: [{ ...state.extensions[0], incarnation: 3 }] };
	assert.equal(await service.isCurrent(), false);
	controller.abort();
	await assert.rejects(service.invoke({ type: 'poll' }), { name: 'AbortError' });
	assert.deepEqual(await service.invoke({ type: 'release' }, new AbortController().signal), { type: 'release' });
	await assert.rejects(openMediaProcessor({ ...host, isAvailable: async () => false }, new AbortController().signal), /Media Processing/);
});

test('WebAssembly plans stills and finite animated files', async () => {
	const wasm = await browserCodecs();
	const settings = { width: 320, height: 180, duration: 600, sound: false };
	for (const [format, frames, frameRate] of [['gif', 8, 12], ['mp4', 18, 30], ['png', 1, 1]] as const) {
		assert.deepEqual(JSON.parse(wasm.motionPlan(JSON.stringify({ ...settings, format }))), { width: 320, height: 180, sound: false, format, frames, frameRate });
	}
});

test('Web MP4 layout uses aggregate metadata and keeps packets in the browser', async () => {
	const wasm = await browserCodecs();
	let payload;
	const output = await assembleMp4(async value => {
		payload = value;
		return JSON.parse(wasm.mp4Layout(JSON.stringify(value)));
	}, video, undefined, new AbortController().signal);
	assert.deepEqual(payload, {
		width: 720, height: 480, frameRate: 30, syncCount: 1,
		video: { count: 2, byteLength: 3, description: 'AUIAH//hAA==' }, audio: null,
	});
	const bytes = Buffer.from(await collectBytes(output));
	assert.deepEqual([...bytes.subarray(40, 43)], [9, 8, 7]);
	assert.equal(bytes.readUInt32BE(43), bytes.length - 43);
	assert.equal(bytes.readUInt32BE(bytes.indexOf('stss') + 12), 1);
	assert.equal(bytes.readUInt32BE(bytes.indexOf('stsz') + 16), 2);
	assert.equal(bytes.readUInt32BE(bytes.indexOf('stsz') + 20), 1);
});

test('MP4 streams more than 256 MiB without collecting the file', async () => {
	const packet = new Uint8Array(byteChunkSize);
	const sizes = Array<number>(1025).fill(packet.length);
	let reads = 0;
	const data = {
		size: sizes.length * packet.length,
		async *stream() { for (const _ of sizes) { reads++; yield packet; } },
	};
	const wasm = await browserCodecs();
	const output = await assembleMp4(async payload => JSON.parse(wasm.mp4Layout(JSON.stringify(payload))), { ...video, sizes, data }, undefined, new AbortController().signal);
	assert.equal(reads, 0);
	let total = 0;
	for await (const chunk of output.stream()) {
		assert.ok(chunk.length <= byteChunkSize);
		total += chunk.length;
	}
	assert.equal(reads, sizes.length);
	assert.equal(total, output.size);
	assert.ok(total > 256 * 1024 * 1024);
});

test('Web MP4 rejects invalid layouts', async () => {
	await assert.rejects(assembleMp4(async () => ({ movie: [] }), video, undefined, new AbortController().signal), /Invalid MP4 layout/);
});

test('media batches preserve packet order and release scratch storage after streaming', async () => {
	const output = new MediaBuffer();
	try {
		for (const color of [1, 2, 3]) {
			output.push(new Uint8Array(byteChunkSize).fill(color));
			await output.drain();
		}
		output.push(Uint8Array.of(4));
		const bytes = await collectBytes(await output.finish());
		assert.equal(bytes.length, 3 * byteChunkSize + 1);
		assert.deepEqual([0, 1, 2, 3].map(index => bytes[index * byteChunkSize]), [1, 2, 3, 4]);
	} finally {
		await output.dispose();
	}
});
