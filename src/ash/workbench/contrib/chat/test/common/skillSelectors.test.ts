import assert from 'node:assert/strict';
import { test } from 'mocha';
import { SkillSelectorCatalog, toSkillSelectors } from '../../common/skillSelectors.js';
import type { SkillDescriptor } from '../../../../../platform/agentHost/common/appServerApi.js';

const commit = {
	name: 'commit',
	description: 'Draft a commit message',
	source: 'user:skill-source:test',
	skill: {
		id: { source: 'user:skill-source:test', name: 'commit' },
		version: { type: 'pinnedDigest' as const, digest: 'sha256:commit' },
	},
};

test('Skill selector matches `$` names and returns exact references in prompt order', () => {
	const catalog = new SkillSelectorCatalog();
	const review = {
		...commit,
		name: 'review',
		skill: { ...commit.skill, id: { ...commit.skill.id, name: 'review' } },
	};
	catalog.setSkills([commit, review]);

	assert.deepEqual(catalog.matching('com').map(skill => skill.name), ['commit']);
	assert.deepEqual(catalog.referencesIn('$review this, then $commit changes and reuse $review'), [review.skill, commit.skill]);
});

test('only built-in guides opt out of suggestions, while exact references remain resolvable', () => {
	const guide: SkillDescriptor = {
		id: { name: 'internal-guide', source: 'builtin:skill-source:ash-release' }, sourceKind: 'builtIn',
		description: 'Guide', metadata: { 'composer-visibility': 'hidden' }, contentDigest: 'sha256:guide', enabled: true, compatible: true,
	};
	const custom: SkillDescriptor = { ...guide, id: { name: 'ash-custom', source: 'user' }, sourceKind: 'user' };
	const selectors = toSkillSelectors([guide, custom]);
	const catalog = new SkillSelectorCatalog();
	catalog.setSkills(selectors);
	assert.deepEqual(catalog.matching('').map(skill => skill.name), ['ash-custom']);
	assert.deepEqual(catalog.matching('internal'), []);
	assert.deepEqual(catalog.referencesIn('$internal-guide'), [selectors[0]!.skill]);
	assert.deepEqual(toSkillSelectors([guide, { ...custom, id: { ...custom.id, name: guide.id.name } }]), []);
});

test('contextual suggestions follow the currently available tools without changing skill references', () => {
	let context: 'ide' | 'github' | undefined;
	const catalog = new SkillSelectorCatalog(key => context === key);
	const selectors = toSkillSelectors(['ash-extension-development', 'github-workflow'].map(name => ({
		id: { name, source: 'builtin:skill-source:ash-release' }, sourceKind: 'builtIn', enabled: true, compatible: true,
		description: name, contentDigest: 'sha256:' + name, metadata: name === 'github-workflow' ? undefined : { 'composer-visibility': 'ide' },
	})));
	catalog.setSkills(selectors);
	assert.deepEqual(catalog.matching(''), []);
	context = 'ide';
	assert.deepEqual(catalog.matching('ash').map(skill => skill.displayName), ['Develop an extension']);
	assert.deepEqual(catalog.suggestionFor(selectors[0]!.skill), selectors[0]);
	context = 'github';
	assert.deepEqual(catalog.matching('').map(skill => skill.displayName), ['GitHub workflow']);
	assert.equal(catalog.suggestionFor(selectors[0]!.skill), undefined);
	assert.deepEqual(catalog.suggestionFor(selectors[1]!.skill), selectors[1]);
});

test('Skill selector ignores unknown names and embedded dollar text', () => {
	const catalog = new SkillSelectorCatalog();
	catalog.setSkills([commit]);

	assert.deepEqual(catalog.referencesIn('price$commit $missing $commitment'), []);
	assert.deepEqual(catalog.referencesIn('use $commit now'), [commit.skill]);
});

test('Skill selector rejects invalid and ambiguous entries', () => {
	const catalog = new SkillSelectorCatalog();
	assert.throws(() => catalog.setSkills([{ ...commit, name: 'Invalid' }]), /Invalid Skill name/);
	assert.throws(() => catalog.setSkills([commit, { ...commit }]), /Duplicate Skill selector name/);
});


test('Skill selector retains captured host digests across edits and catalog refreshes', () => {
	const catalog = new SkillSelectorCatalog();
	const newer = { ...commit, skill: { ...commit.skill, version: { type: 'pinnedDigest' as const, digest: 'new' } } };
	catalog.setSkills([newer]);
	assert.deepEqual(catalog.referencesIn('$commit more text', [commit.skill]), [commit.skill]);
	assert.deepEqual(catalog.referencesIn('removed token', [commit.skill]), []);
	catalog.setSkills([]);
	assert.deepEqual(catalog.referencesIn('$commit more text', [commit.skill]), [commit.skill]);
});
