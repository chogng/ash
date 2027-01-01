import * as assert from 'node:assert/strict';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ICanvasGrants } from '../../../../../platform/artifactCatalog/common/canvasGrants.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ArtifactAssetContextService } from '../../browser/artifactAssetContextService.js';

const target = { sessionId: 'session', threadId: 'thread', documentId: generateUuid(), bindingId: 'binding', kind: 'design' } as const;
const caller = (assetGrant: string) => ({
	...target, turnId: 'turn', artifact: {
		type: 'bound', kind: target.kind, bindingId: target.bindingId, origin: 'chat', assetGrant,
	}
} as const);

function selection(count: number, services: InstantiationService) {
	const assets = Array.from({ length: count }, (_, i) => ({
		id: 'text-' + i, title: 'Item ' + i, kind: 'text' as const, text: 'Text ' + i, addedAt: i, pinned: false,
	}));
	const group = { id: 'collection', name: 'Group', assetIds: new Set(assets.map(asset => asset.id)) };
	return new ArtifactAssetContextService({
		_serviceBrand: undefined, getChatDefaultCollectionId: async () => group.id,
		snapshot: async () => ({ assets, collections: [group], pins: new Map([[target.documentId, group.id]]) }),
	}, services);
}

test('An unmirrored canvas selection stays complete in its window and is never sent partially', async () => {
	for (const available of [true, false]) {
		using services = new InstantiationService();
		services.registerInstance(ICanvasGrants, { _serviceBrand: undefined, available, async update() { assert.fail('unexpected grant'); } });
		const count = available ? 257 : 1;
		using assets = selection(count, services);
		const id = await assets.prepare(target, 'Use my selection', undefined);
		assert.ok(id);
		assert.equal((await assets.resolve(caller(id))).length, count);
		await assert.rejects(assets.resolve({ ...caller(id), turnId: 'other' }));
	}
});

test('A saved binding mirrors its complete selection and revokes it on cancellation', async () => {
	using services = new InstantiationService();
	const signal = new AbortController();
	const calls: string[] = [];
	let captured: string | undefined;
	services.registerInstance(ICanvasGrants, {
		_serviceBrand: undefined, available: true, async update(params) {
			calls.push(params.type);
			if (params.type === 'assets') {
				captured = params.grantId;
				assert.deepEqual(params.target, target);
				assert.deepEqual(params.source, { collections: ['collection'], pinned: true });
				assert.deepEqual(params.entries.map(entry => entry.id), ['text-0', 'text-1']);
				signal.abort();
			} else if (params.type === 'revoke') {
				assert.equal(params.grantId, captured);
			}
		}
	});
	using assets = selection(2, services);
	await assert.rejects(assets.prepare(target, 'Use my selection', signal.signal), { name: 'AbortError' });
	assert.deepEqual(calls, ['assets', 'revoke']);
	assert.ok(captured);
	await assert.rejects(assets.resolve(caller(captured)));
});
