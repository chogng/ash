import { localize } from '../../../nls.js';
import type { IExtensionHostApi, JsonValue } from '../../extensions/common/extensionHostApi.js';

const extensionId = 'ash.media-processing';
const capability = 'media.motion.v1';

type Host = Pick<IExtensionHostApi, 'isAvailable' | 'list' | 'activateByEvent' | 'invoke'>;

/** Pin every job operation to the original process, including cleanup after cancellation. */
export async function openMediaProcessor(host: Host, signal: AbortSignal) {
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
	const motion = runtime?.registrations.find(entry => entry.kind === 'dataChannel' && entry.channelId === capability);
	if (runtime?.lifecycle !== 'ready' || runtime.incarnation === undefined || !motion) {
		throw new Error(localize('media.motion.unavailable', 'Motion export requires the built-in Media Processing extension. Check that it is enabled and running.'));
	}
	const { activationGeneration, incarnation } = runtime;
	const invoke = async (payload: JsonValue, cancellation = signal) => {
		cancellation.throwIfAborted();
		const result = await host.invoke({
			extensionId, activationGeneration, incarnation, registrationId: motion.registrationId,
			operation: 'receiveData', payload, deadlineUnixMillis: Date.now() + 30_000,
		}, cancellation);
		cancellation.throwIfAborted();
		return result;
	};
	return {
		invoke,
		async isCurrent() {
			const active = await current();
			return active?.lifecycle === 'ready' && active.activationGeneration === activationGeneration && active.incarnation === incarnation;
		},
	};
}
