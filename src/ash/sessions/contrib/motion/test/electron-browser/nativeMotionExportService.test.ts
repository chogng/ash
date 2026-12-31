import assert from 'node:assert/strict';
import { test } from 'mocha';
import { byteChunkSize, byteSource, collectBytes } from '../../../../../base/common/byteStream.js';
import { isRecord } from '../../../../../base/common/types.js';
import { createDisconnectedExtensionHostApi } from '../../../../../platform/extensions/browser/extensionHostApi.js';
import type { IExtensionHostApi, JsonValue } from '../../../../../platform/extensions/common/extensionHostApi.js';
import type { MotionFrame } from '../../common/motion.js';
import type { MotionRenderRequest } from '../../common/motionRender.js';
import { nativeMotionScene } from '../../electron-browser/motionScene.js';
import { NativeMotionExportService } from '../../electron-browser/nativeMotionExportService.js';

const bounds = { width: 100, height: 50, x: 0, y: 0, rotation: 0, fill: '#ffffff' };
const frame: MotionFrame = { ...bounds, kind: 'frame', id: 'f', clip: true, children: [], scene: { duration: 1000 } };

function request(snapshot: MotionFrame = frame): MotionRenderRequest {
	return {
		settings: { format: 'png', width: 100, height: 50, duration: 1000, sound: false },
		images: [{ id: 'poster', sha256: 'poster-bytes', width: 200, height: 100, mediaType: 'image/png' }],
		scenes: [{ frame: snapshot, videos: [] }],
	};
}

function service(respond: (op: Record<string, unknown>, signal: AbortSignal) => JsonValue) {
	const host: IExtensionHostApi = {
		...createDisconnectedExtensionHostApi(async operation => { throw new Error(operation); }),
		isAvailable: async () => true,
		list: async () => ({
			generation: 1,
			extensions: [{
				id: 'ash.media-processing', version: '1.0.0', packageDigest: 'digest', runtimeApiVersion: 1, lifecycle: 'ready',
				activationGeneration: 5, incarnation: 2, failure: undefined, stderr: '', outputEvents: [],
				registrations: [{ kind: 'dataChannel', channelId: 'media.motion.v1', registrationId: 'render' }],
			}],
		}),
		invoke: async ({ payload }, signal) => {
			assert.ok(isRecord(payload));
			return respond(payload, signal);
		},
	};
	return new NativeMotionExportService(host);
}

const image = { ...bounds, kind: 'image', id: 'v', assetId: 'a', assetVersionId: 'poster', crop: { x: 0, y: 0, width: 1, height: 1 } } as const;

test('Native Motion sends only visible media and drawable text, excluding links and notes', async () => {
	const snapshot: MotionFrame = {
		...frame, speakerNotes: 'private notes',
		children: [
			{ ...frame, visible: false, id: 'hidden', children: [{ ...image, id: 'other', assetVersionId: 'unrelated' }] },
			{ ...bounds, kind: 'text', id: 'title', text: 'Ash', fontSize: 18, paragraphIndent: 6, listType: 'number', textRuns: [{ start: 0, end: 3, style: { fontWeight: 700, lineHeight: 24, textLink: 'https://example.org' } }] },
			image,
		],
	};
	const { assets, manifest } = await nativeMotionScene({
		...request(snapshot),
		scenes: [{ frame: snapshot, videos: [{ shapeId: 'v', sha256: 'clip', mediaType: 'video/mp4' }] }],
	});
	assert.deepEqual([...assets], ['clip']);
	assert.doesNotMatch(manifest, /private notes|example.org|poster-bytes|unrelated/);
	const scene = JSON.parse(manifest).scenes[0];
	const title = scene.frame.children[0];
	assert.equal(title.paragraphIndent, 6);
	assert.equal(title.listType, 'number');
	assert.deepEqual(title.textRuns[0].style, { fontWeight: 700, lineHeight: 24, textDecoration: 'underline' });
	assert.deepEqual(scene.videos, [{ shapeId: 'v', sha256: 'clip', mediaType: 'video/mp4', width: 200, height: 100 }]);
});

test('Cancellation during native job allocation releases the job without uploading', async () => {
	const controller = new AbortController();
	const operations: unknown[] = [];
	const exporter = service((op, signal): JsonValue => {
		operations.push(op.type);
		if (op.type === 'begin') {
			controller.abort();
			return { type: 'started', job: 'j' };
		}
		assert.equal(signal.aborted, false);
		assert.equal(op.job, 'j');
		return { type: 'ok' };
	});
	await assert.rejects(exporter.render(request(), async () => assert.fail(), controller.signal, () => { }), { name: 'AbortError' });
	assert.deepEqual(operations, ['begin', 'release']);
});

test('Native Motion uploads bounded chunks and reads the result only when consumed', async () => {
	const offsets: unknown[] = [];
	const reads: unknown[] = [];
	const exporter = service((op): JsonValue => {
		switch (op.type) {
			case 'begin': return { type: 'started', job: 'j' };
			case 'append':
				if (op.name === 'poster-bytes') offsets.push(op.offset);
				assert.ok(Buffer.from(String(op.data), 'base64').length <= byteChunkSize);
				return { type: 'ok' };
			case 'render': return { type: 'ok' };
			case 'poll': return { type: 'output', size: 3 };
			case 'read':
				reads.push(op.offset);
				return { type: 'chunk', data: op.offset === 0 ? 'AQI=' : 'Aw==' };
			case 'release': return { type: 'ok' };
			default: return assert.fail();
		}
	});
	const output = await exporter.render(request({ ...frame, children: [image] }), async hash => {
		assert.equal(hash, 'poster-bytes');
		return byteSource(new Uint8Array(byteChunkSize + 1));
	}, new AbortController().signal, () => { });
	try {
		assert.deepEqual(offsets, [0, byteChunkSize]);
		assert.deepEqual(reads, []);
		assert.deepEqual([...await collectBytes(output)], [1, 2, 3]);
		assert.deepEqual(reads, [0, 2]);
	} finally {
		await output.dispose();
	}
});
