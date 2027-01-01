import { timeout } from '../../../base/common/async.js';
import { decodeBase64Strict, encodeBase64, VSBuffer } from '../../../base/common/buffer.js';
import { byteChunkSize, byteSource, chunkBytes, exactBytes, type IByteSource } from '../../../base/common/byteStream.js';
import { isRecord } from '../../../base/common/types.js';
import { localize } from '../../../nls.js';
import type { IExtensionHostApi, JsonValue } from '../../extensions/common/extensionHostApi.js';

const extensionId = 'ash.media-processing';
type Capability = 'media.motion.v1' | 'media.still.v1';

export class MediaProcessorUnavailable extends Error { }

type Host = Pick<IExtensionHostApi, 'isAvailable' | 'list' | 'activateByEvent' | 'invoke'>;

/** Pin every job operation to the original process, including cleanup after cancellation. */
export async function openMediaProcessor(host: Host, signal: AbortSignal, capability: Capability = 'media.motion.v1') {
	signal.throwIfAborted();
	const current = async () => (await host.list()).extensions.find(entry => entry.id === extensionId);
	let runtime = await host.isAvailable() ? await current() : undefined;
	if (runtime?.lifecycle === 'dormant') {
		signal.throwIfAborted();
		const snapshot = await host.activateByEvent({
			extensionId, activationGeneration: runtime.activationGeneration,
			event: { type: 'capability', capability },
		});
		runtime = snapshot.extensions.find(entry => entry.id === extensionId);
	}
	signal.throwIfAborted();
	const registration = runtime?.registrations.find(entry => entry.kind === 'dataChannel' && entry.channelId === capability);
	if (runtime?.lifecycle !== 'ready' || runtime.incarnation === undefined || !registration) {
		if (capability === 'media.still.v1') throw new MediaProcessorUnavailable('No native still processor');
		throw new MediaProcessorUnavailable(localize('media.motion.unavailable', 'Motion export requires the built-in Media Processing extension. Check that it is enabled and running.'));
	}
	const { activationGeneration, incarnation } = runtime;
	const invoke = async (payload: JsonValue, cancellation = signal) => {
		cancellation.throwIfAborted();
		const result = await host.invoke({
			extensionId, activationGeneration, incarnation, registrationId: registration.registrationId,
			operation: 'receiveData', payload, deadlineUnixMillis: Date.now() + 30_000,
		}, cancellation);
		cancellation.throwIfAborted();
		return result;
	};
	return {
		capability, invoke,
		async isCurrent() {
			const active = await current();
			return active?.lifecycle === 'ready' && active.activationGeneration === activationGeneration && active.incarnation === incarnation;
		},
	};
}

/** The channel owns the files. Consumers must release even an unread output. */
export async function runMediaJob(processor: Awaited<ReturnType<typeof openMediaProcessor>>, manifest: string, assets: ReadonlySet<string>,
	read: (digest: string) => Promise<IByteSource>, signal: AbortSignal, report: (progress: number) => void) {
	signal.throwIfAborted();
	// Always collect the new job ID, even if the user cancels during allocation.
	const start = await processor.invoke({ type: 'begin' }, AbortSignal.timeout(30_000));
	if (!isRecord(start) || start.type !== 'started' || typeof start.job !== 'string') throw new Error('Invalid media job');
	const job = start.job;
	const dispose = async () => {
		// Cancellation must not cancel the release request itself. A retired
		// activation has already dropped all its jobs and cannot be reused.
		await processor.invoke({ type: 'release', job }, AbortSignal.timeout(5000)).catch(() => undefined);
	};
	const invoke = async (type: string, fields: Record<string, JsonValue> = {}) => {
		const reply = await processor.invoke({ type, job, ...fields });
		if (!isRecord(reply)) throw new Error('Invalid media response');
		if (reply.type === 'failed') throw new Error(String(reply.message));
		return reply;
	};
	const upload = async (name: string, source: IByteSource) => {
		let offset = 0;
		for await (const chunk of chunkBytes(exactBytes(source.stream(), source.size), byteChunkSize)) {
			signal.throwIfAborted();
			const reply = await invoke('append', { name, offset, size: source.size, data: encodeBase64(VSBuffer.wrap(chunk)) });
			if (reply.type !== 'ok') throw new Error('Media upload failed');
			offset += chunk.byteLength;
		}
	};
	try {
		await upload('scene', byteSource(new TextEncoder().encode(manifest)));
		for (const hash of assets) {
			signal.throwIfAborted();
			await upload(hash, await read(hash));
		}
		if ((await invoke('render')).type !== 'ok') throw new Error('Could not start media export');
		while (true) {
			const reply = await invoke('poll');
			const { size, progress } = reply;
			if (reply.type === 'output' && typeof size === 'number' && Number.isSafeInteger(size) && size > 0) {
				return {
					size, dispose,
					async *stream() {
						let offset = 0;
						while (offset < size) {
							const chunk = await invoke('read', { offset });
							if (chunk.type !== 'chunk' || typeof chunk.data !== 'string') throw new Error('Missing media chunk');
							const data = decodeBase64Strict(chunk.data).buffer;
							offset += data.byteLength;
							if (!data.byteLength || offset > size) throw new Error('Invalid media size');
							yield data;
						}
						if (!await processor.isCurrent()) throw new Error(localize('sessions.motion.providerChanged', 'Media Processing was disabled or restarted. Please export again.'));
						signal.throwIfAborted();
						report(1);
					},
				};
			}
			if (reply.type !== 'progress' || typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1) throw new Error('Invalid media progress');
			report(progress);
			await timeout(processor.capability === 'media.still.v1' ? 20 : 100);
		}
	} catch (error) {
		await dispose();
		throw error;
	}
}
