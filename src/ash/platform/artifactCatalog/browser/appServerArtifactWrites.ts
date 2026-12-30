import { DeferredPromise } from '../../../base/common/async.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { Schemas } from '../../../base/common/network.js';
import { extUriBiasedIgnorePathCase as paths } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import type { IChannel } from '../../../base/parts/ipc/common/ipc.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest } from '../../agentHost/browser/appServerRequest.js';
import { artifactFilesRoot } from '../common/artifactFiles.js';
import type { ArtifactWriteLease, IArtifactWriteService } from '../common/artifactWrites.js';

/** The local connection owns claims even when the active workspace is remote. */
export class AppServerArtifactWrites implements IArtifactWriteService {
	readonly onDidReconnect: Event<void>;
	private readonly profile = URI.from({ scheme: Schemas.vscodeUserData, path: '/user' });

	constructor(private readonly client: AppServerProtocolClient, private readonly home: URI, private readonly files: IChannel) {
		this.onDidReconnect = listener => client.onStateChange(state => { if (state === 'ready') listener(); });
	}

	async acquire(target: URI): Promise<ArtifactWriteLease | undefined> {
		const logical = paths.normalizePath(target);
		const root = artifactFilesRoot(this.profile);
		const mounted = paths.isEqualOrParent(logical, root) && logical.path.endsWith('.ash-design');
		const packageRoot = mounted ? URI.joinPath(artifactFilesRoot(this.home), logical.path.slice(root.path.length + 1)) : logical;
		const resource = paths.getComparisonKey(packageRoot);
		const client = this.client;
		const connection = client.generation;
		const current = () => client.state === 'ready' && client.generation === connection;
		const { generation } = await appServerRequest(client, 'artifactCatalog/claimWrite', { resource });
		if (!generation || !current()) return undefined;

		const lifetime = new DisposableStore();
		const lost = lifetime.add(new Emitter<void>());
		const installed = new DeferredPromise<boolean>();
		const dispose = () => {
			if (lifetime.isDisposed) return;
			lifetime.dispose();
			if (current()) {
				// A disconnected connection releases all its generations in the server.
				void appServerRequest(client, 'artifactCatalog/releaseWrite', { resource, generation }).catch(() => { });
			}
		};
		lifetime.add(client.onStateChange(() => {
			if (current()) return;
			if (!installed.isSettled) void installed.complete(false);
			lost.fire();
			dispose();
		}));
		try {
			// The profile mount serializes this subscription with writes and relocation.
			// Other providers retain their own conditional-write mechanism.
			const fence = { resource: packageRoot.toString(), generation };
			if (mounted) {
				lifetime.add(this.files.listen<boolean>('writeFence', fence)(ok => { void installed.complete(ok); }));
				if (!await installed.p || !current()) { dispose(); return undefined; }
			}
			return {
				get valid() { return !lifetime.isDisposed && current(); },
				generation: mounted ? generation : undefined,
				onDidLose: lost.event,
				collectBlocks: mounted ? (expectedRevision, hashes) => this.files.call<void>('collectBlocks', { ...fence, expectedRevision, hashes }) : undefined,
				deletePackage: mounted ? expectedRevision => this.files.call<void>('deleteOwned', { ...fence, expectedRevision }) : undefined,
				dispose, [Symbol.dispose]: dispose,
			};
		} catch (error) {
			dispose();
			throw error;
		}
	}
}
