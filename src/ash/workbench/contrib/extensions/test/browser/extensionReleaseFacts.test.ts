import assert from 'node:assert/strict';
import { test } from 'mocha';
import type { SkillDescriptor } from '../../../../../platform/agentHost/common/appServerApi.js';
import { ashPackageVerification, ashSkillVerification, packageFacts, releaseMetadata, skillFacts } from '../../browser/extensionReleaseFacts.js';
import { ExtensionsInputSource } from '../../common/extensionsInput.js';

const skill: SkillDescriptor = {
	id: { source: 'extension_packages-ash.docs@team:skill-source:review', name: 'review' },
	sourceKind: 'extensions', description: 'Review', contentDigest: 'digest', enabled: true, compatible: true,
	package: { id: 'ash.docs@team', loadRelease: async () => assert.fail('formatting must not fetch a release') },
};
const release = { developer: { name: 'Ash', verified: true }, version: '1.2.0', installedSizeBytes: 4096, updatedAt: '2026-12-12' };

test('Ash publisher verification is lazy and bound to the signed release and installed digest', async () => {
	const pkg = { id: 'ash.docs@ash', version: release.version, digest: 'a'.repeat(64) };
	const listing = {
		package: pkg, developer: release.developer, source: 'official' as const, packageType: 'plugin',
		displayName: 'Docs', description: '', license: 'MIT', upstream: null, capabilities: [],
	};
	let reads = 0;
	const extensions = { get: async () => { reads++; return listing; } };
	const verify = ashPackageVerification(extensions, pkg);
	assert.equal(ashPackageVerification(extensions, { ...pkg, id: 'ash.docs@other' }), false);
	assert.equal(reads, 0);
	assert.ok(typeof verify === 'function');
	assert.deepEqual(await Promise.all([verify(), verify()]), [true, true]);
	assert.equal(reads, 1);
	for (const invalid of [
		{ source: 'offline' as const },
		{ developer: { name: 'Ash', verified: false } },
		{ developer: { name: 'Other', verified: true } },
		{ package: { ...pkg, digest: 'b'.repeat(64) } },
		{ package: { ...pkg, version: '1.1.0' } },
	]) {
		const check = ashPackageVerification({ get: async () => ({ ...listing, ...invalid }) }, pkg);
		assert.ok(typeof check === 'function');
		assert.equal(await check(), false);
	}
});

test('Ash publisher icons exclude self-declared authors and mismatched skill authors', async () => {
	const owner = { id: 'ash.docs@ash', loadRelease: async () => release };
	const other = ashSkillVerification({ ...skill, package: owner, metadata: { author: 'Someone else' } });
	assert.ok(typeof other === 'function');
	assert.equal(await other(), false);
	assert.equal(ashSkillVerification({ ...skill, package: owner, sourceKind: 'plugin', metadata: { author: 'Ash' } }), false);
});

test('A packaged skill without its own metadata shares the package identity and registry label', () => {
	const facts = skillFacts(skill, release);
	assert.deepEqual(facts, {
		developer: release.developer, identifier: 'ash.docs', version: '1.2.0', updated: '2026-12-12', source: 'Marketplace (team)', size: { kind: 'installed', bytes: 4096 },
	});
	assert.equal(releaseMetadata(facts), releaseMetadata(packageFacts(ExtensionsInputSource.Registry, { ...release, id: 'ash.docs@team' })));
});

test('Only default marketplace releases omit the source label', () => {
	const listing = { id: 'ash.docs@ash', version: '1.0.0' };
	assert.equal(packageFacts(ExtensionsInputSource.Registry, listing).source, undefined);
	assert.equal(packageFacts(ExtensionsInputSource.Registry, { ...listing, id: 'ash.docs@team' }).source, 'Marketplace (team)');
	assert.equal(packageFacts(ExtensionsInputSource.Local, listing).source, 'Local plugin');
	assert.equal(packageFacts(ExtensionsInputSource.BuiltIn, listing).source, 'Built-in');
	assert.equal(packageFacts('offline', listing).source, 'Offline package');
	assert.equal(skillFacts(skill, { version: '1.0.0', offline: true }).source, 'Offline package');
});

test('Pending package verification does not assign a badge and a different author cannot inherit verification', () => {
	const matching = { ...skill, metadata: { author: 'Ash' } };
	assert.deepEqual(skillFacts(matching).developer, { name: 'Ash' });
	assert.deepEqual(skillFacts(matching, release).developer, release.developer);
	const other = { ...skill, metadata: { author: 'Another author', verified: 'true', version: '2.0.0', 'updated-at': '2026-12-01' } };
	assert.deepEqual(skillFacts(other, release), {
		developer: { name: 'Another author', verified: false }, identifier: 'ash.docs', version: '2.0.0', updated: '2026-12-01', source: 'Marketplace (team)', size: { kind: 'installed', bytes: 4096 },
	});
});

test('Workspace attribution is independent of the source string and claimed verification', () => {
	const workspace: SkillDescriptor = {
		...skill, id: { source: 'builtin:skill-source:ash-release', name: 'review' }, sourceKind: 'directory', package: undefined,
		metadata: { author: 'Ash', verified: 'true' },
	};
	const facts = skillFacts(workspace);
	assert.deepEqual(facts.developer, { name: 'Ash', verified: false });
	assert.equal(facts.identifier, 'review');
	assert.equal(facts.source, 'Workspace');
	assert.equal(skillFacts({ ...workspace, metadata: {} }).developer, undefined);
});
