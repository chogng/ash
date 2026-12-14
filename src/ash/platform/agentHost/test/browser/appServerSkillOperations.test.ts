import assert from 'node:assert/strict';
import { test } from 'mocha';
import type { AppServerProtocolClient } from '../../browser/appServerProtocolClient.js';
import { createAppServerSkillOperations } from '../../browser/appServerApi.js';

for (const enablement of [undefined, 'disabled', 'enabled'] as const) {
	test(`Skill registration reuses the owning source and revision (${enablement ?? 'new'})`, async () => {
		const calls: { method: string; params: Record<string, unknown>; }[] = [];
		const rootReference = '/fixture-home/.ash/skills';
		const id = 'user:skill-source:personal';
		const connection = {
			async request(definition: { method: string; }, params: Record<string, unknown>) {
				calls.push({ method: definition.method, params });
				return definition.method === 'config/read'
					? { revision: 12, skillSources: enablement ? { [id]: { id, rootReference, enablement } } : {} }
					: {};
			},
		} as unknown as AppServerProtocolClient;
		await createAppServerSkillOperations(connection).registerSource(rootReference);
		if (enablement === 'enabled') {
			assert.deepEqual(calls, [{ method: 'config/read', params: {} }]);
		} else {
			assert.equal(calls.length, 2);
			assert.equal(calls[1].params.expectedRevision, 12);
			assert.equal(typeof calls[1].params.commandId, 'string');
			if (enablement === 'disabled') {
				assert.equal(calls[1].method, 'skill/source/enablement/set');
				assert.equal(calls[1].params.sourceId, id);
				assert.equal(calls[1].params.enablement, 'enabled');
			} else {
				assert.equal(calls[1].method, 'skill/source/add');
				const source = calls[1].params.source as { id: string; rootReference: string; enablement: string; };
				assert.match(source.id, /^user:skill-source:customize-/);
				assert.equal(source.rootReference, rootReference);
				assert.equal(source.enablement, 'enabled');
			}
		}
	});
}

test('Skill source configuration conflicts are returned without retrying the mutation', async () => {
	const methods: string[] = [];
	const conflict = new Error('Configuration revision conflict');
	const connection = {
		async request(definition: { method: string; }) {
			methods.push(definition.method);
			if (definition.method === 'config/read') return { revision: 12, skillSources: {} };
			throw conflict;
		},
	} as unknown as AppServerProtocolClient;
	await assert.rejects(createAppServerSkillOperations(connection).registerSource('/fixture-home/.ash/skills'), error => error === conflict);
	assert.deepEqual(methods, ['config/read', 'skill/source/add']);
});

test('Managed skills read developer verification only from their own active package and host', async () => {
	const calls: string[] = [];
	const id = 'ash.docs@ash';
	const pkg = { id, version: '1.2.0', digest: 'installed' };
	const developer = { name: 'Ash', verified: true };
	const skill = (sourceKind: string, source: string) => ({
		id: { name: 'review', source }, sourceKind, description: 'Review', metadata: { author: 'Ash', verified: 'true' },
		contentDigest: 'content', enablement: 'disabled', compatibility: { type: 'compatible' },
	});
	const source = 'extension_packages-ash.docs@ash:skill-source:review';
	let digest = pkg.digest;
	let online = true;
	let generation = 1;
	const connection = {
		get generation() { return generation; },
		async request(definition: { method: string; }, params: unknown) {
			calls.push(definition.method);
			switch (definition.method) {
				case 'config/read': return { revision: 2 };
				case 'skills/list': return {
					generation: 1, diagnostics: [], skills: [
						{ ...skill('extensions', source), firstInstalledAt: 1234 }, skill('plugin', 'plugin-team/docs:skill-source:review'),
						skill('user', source), skill('directory', 'builtin:skill-source:ash-release'),
						skill('extensions', 'extension_packages-ash.docs@ash:skill-source:other'),
					],
				};
				case 'extensions/listInstalled': return {
					packages: [
						{ state: 'installed', package: { ...pkg, id: 'ash.docs@other' }, capabilities: [{ kind: 'skill', id: 'review' }] },
						{ state: 'installed', package: pkg, installedSizeBytes: 7654, capabilities: [{ kind: 'skill', id: 'review' }] },
					]
				};
				case 'extensions/get':
					assert.deepEqual(params, { packageId: id, version: pkg.version });
					if (!online) { throw new Error('Offline'); }
					return { package: { ...pkg, digest }, developer, updatedAt: '2026-12-12', archiveSizeBytes: 2048 };
				case 'plugin/list': return {
					packages: [
						{ id: 'team/docs', effective: false, version: '0.8.0' },
						{ id: 'team/docs', effective: true, version: '0.9.0', developer: { name: 'Ash', verified: false } },
					]
				};
				default: return assert.fail(definition.method);
			}
		},
	} as unknown as AppServerProtocolClient;
	const { catalog } = await createAppServerSkillOperations(connection).read('session');
	assert.deepEqual(calls, ['config/read', 'skills/list']);
	assert.deepEqual(catalog.skills.map(entry => entry.package?.id), [id, 'team/docs', undefined, undefined, undefined]);
	const [marketplace, local] = catalog.skills;
	assert.equal(marketplace.firstInstalledAt, 1234);
	assert.deepEqual(await marketplace.package?.loadRelease(), { developer, version: pkg.version, updatedAt: '2026-12-12', installedSizeBytes: 7654 });
	assert.deepEqual(await local.package?.loadRelease(), { developer: { name: 'Ash', verified: false }, version: '0.9.0', updatedAt: undefined });
	digest = 'replacement';
	assert.deepEqual(await marketplace.package?.loadRelease(), { version: pkg.version, installedSizeBytes: 7654 });
	online = false;
	assert.deepEqual(await marketplace.package?.loadRelease(), { version: pkg.version, installedSizeBytes: 7654 });
	generation++;
	const count = calls.length;
	assert.equal(await marketplace.package?.loadRelease(), undefined);
	assert.equal(calls.length, count);
});
