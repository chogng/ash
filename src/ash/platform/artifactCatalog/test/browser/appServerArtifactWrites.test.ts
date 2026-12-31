import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Schemas } from '../../../../base/common/network.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { AppServerProtocolClient } from '../../../agentHost/browser/appServerProtocolClient.js';
import { AppServerArtifactWrites } from '../../browser/appServerArtifactWrites.js';

test('Desktop canvas claims bind a profile package to one live connection and storage subscription', async () => {
	using states = new Emitter<string>();
	using installed = new Emitter<boolean>();
	const home = URI.file('/profile');
	const path = '/Artifacts/design/' + generateUuid();
	const target = URI.from({ scheme: Schemas.vscodeUserData, path: '/user' + path });
	const disk = URI.joinPath(home, path);
	const resource = extUriBiasedIgnorePathCase.getComparisonKey(disk);
	const releases: string[] = [];
	const client = {
		state: 'ready', generation: 1, onStateChange: states.event,
		async request({ method }: { method: string; }, params: { resource: string; generation?: string; }) {
			assert.equal(params.resource, resource);
			if (method === 'artifactCatalog/releaseWrite') {
				releases.push(params.generation!);
				return;
			}
			assert.equal(method, 'artifactCatalog/claimWrite');
			return { generation: generateUuid() };
		},
	};
	let subscribing = new DeferredPromise<string>();
	const writes = new AppServerArtifactWrites(client as unknown as AppServerProtocolClient, home, {
		async call() { throw new Error('Unexpected file operation'); },
		listen<T>(event: string, value: { resource: string; generation: string; }) {
			assert.equal(event, 'writeFence');
			assert.equal(value.resource, disk.toString());
			void subscribing.complete(value.generation);
			return installed.event as Event<T>;
		},
	});
	const first = writes.acquire(target);
	const generation = await subscribing.p;
	installed.fire(true);
	using owner = await first;
	assert.ok(owner?.valid);
	assert.equal(owner.generation, generation);
	let losses = 0;
	using loss = owner.onDidLose(() => losses++);
	client.state = 'crashed';
	states.fire(client.state);
	assert.equal(losses, 1);
	assert.equal(owner.valid, false);
	assert.equal(installed.hasListeners(), false);

	client.state = 'ready';
	client.generation++;
	states.fire(client.state);
	subscribing = new DeferredPromise<string>();
	const second = writes.acquire(target);
	const denied = await subscribing.p;
	installed.fire(false);
	assert.equal(await second, undefined);
	assert.deepEqual(releases, [denied]);

	subscribing = new DeferredPromise<string>();
	const pending = writes.acquire(target);
	await subscribing.p;
	client.state = 'stopped';
	states.fire(client.state);
	assert.equal(await pending, undefined);
	assert.equal(installed.hasListeners(), false);
	assert.deepEqual(releases, [denied]);
});
