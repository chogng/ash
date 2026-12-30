import { DeferredPromise } from '../../../base/common/async.js';
import { Event } from '../../../base/common/event.js';
import { extUri } from '../../../base/common/resources.js';
import type { URI } from '../../../base/common/uri.js';
import type { ArtifactWriteLease, IArtifactWriteService } from '../common/artifactWrites.js';

/** The browser releases an exclusive lock even when the owning tab crashes. */
export class WebArtifactWrites implements IArtifactWriteService {
	readonly onDidReconnect = Event.None;
	constructor(private readonly locks: LockManager) { }

	async acquire(resource: URI): Promise<ArtifactWriteLease | undefined> {
		if (!this.locks) return undefined;
		const result = new DeferredPromise<ArtifactWriteLease | undefined>();
		const release = new DeferredPromise<void>();
		const key = 'ash-artifact:' + extUri.getComparisonKey(extUri.normalizePath(resource));
		void this.locks.request(key, { mode: 'exclusive', ifAvailable: true }, async lock => {
			if (!lock) return result.complete(undefined);
			const dispose = () => { void release.complete(); };
			await result.complete({
				get valid() { return !release.isSettled; },
				onDidLose: Event.None,
				dispose, [Symbol.dispose]: dispose,
			});
			await release.p;
		}).catch(error => result.error(error));
		return result.p;
	}
}
