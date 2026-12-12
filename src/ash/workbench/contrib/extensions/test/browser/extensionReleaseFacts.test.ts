import assert from 'node:assert/strict';
import { test } from 'mocha';
import type { SkillDescriptor } from '../../../../../platform/agentHost/common/appServerApi.js';
import { packageFacts, releaseMetadata, skillFacts } from '../../browser/extensionReleaseFacts.js';
import { ExtensionsInputSource } from '../../common/extensionsInput.js';

const skill: SkillDescriptor = {
	id: { source: 'extension_packages-ash.docs@team:skill-source:review', name: 'review' },
	sourceKind: 'extensions', description: 'Review', contentDigest: 'digest', enabled: true, compatible: true,
	package: { id: 'ash.docs@team', loadRelease: async () => assert.fail('formatting must not fetch a release') },
};
const release = { developer: { name: 'Ash', verified: true }, version: '1.2.0', updatedAt: '2026-12-12' };

test('A packaged skill without its own metadata shares the package identity and registry label', () => {
	const facts = skillFacts(skill, release);
	assert.deepEqual(facts, {
		developer: release.developer, identifier: 'ash.docs', version: '1.2.0', updated: '2026-12-12', source: 'Marketplace (team)',
	});
	assert.equal(releaseMetadata(facts), releaseMetadata(packageFacts(ExtensionsInputSource.Registry, { ...release, id: 'ash.docs@team' })));
});

test('Pending package verification does not assign a badge and a different author cannot inherit verification', () => {
	const matching = { ...skill, metadata: { author: 'Ash' } };
	assert.deepEqual(skillFacts(matching).developer, { name: 'Ash' });
	assert.deepEqual(skillFacts(matching, release).developer, release.developer);
	const other = { ...skill, metadata: { author: 'Another author', verified: 'true', version: '2.0.0', 'updated-at': '2026-12-01' } };
	assert.deepEqual(skillFacts(other, release), {
		developer: { name: 'Another author', verified: false }, identifier: 'ash.docs', version: '2.0.0', updated: '2026-12-01', source: 'Marketplace (team)',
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
