import '../../../github/browser/githubPlugin.contribution.js';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { getBuiltInAgentPlugin, getRegistryPluginIcon, localAgentPluginItem } from '../../browser/agentPluginEditor/agentPluginItems.js';
import { ExtensionsInputSource, getExtensionFallbackIcon } from '../../common/extensionsInput.js';

test('installed and local plugins can supply a known glyph without using a remote image or a name heuristic', () => {
	for (const source of [ExtensionsInputSource.Registry, ExtensionsInputSource.Local]) {
		const id = source === ExtensionsInputSource.Registry ? 'marketplace.demo@ash' : 'local/demo';
		assert.equal(getExtensionFallbackIcon(id, source), Lxicon.extensions);
		assert.equal(getExtensionFallbackIcon(id, source, 'openai'), Lxicon.openai);
		assert.equal(getExtensionFallbackIcon(id, source, 'https://host/image'), Lxicon.extensions);
	}
	const item = localAgentPluginItem({
		id: 'local/demo', displayName: 'Demo', description: 'Read an export.', iconSlug: 'openai', digest: 'update', version: '1.0.0',
		hasEditorExtensions: false, permissions: [], enabled: true, effective: true, granted: true, revoked: false,
	});
	assert.equal(item.summary.description, 'Read an export.');
	assert.equal(item.summary.iconSlug, 'openai');
});


test('only registry IDs linked to built-in plugins have branded fallback icons', () => {
	assert.equal(getRegistryPluginIcon('ash.github@ash'), Lxicon.github);
	assert.equal(getRegistryPluginIcon('ash.github@other'), Lxicon.extensions);
	assert.equal(getRegistryPluginIcon('marketplace.github@ash'), Lxicon.github);
	assert.equal(getRegistryPluginIcon('marketplace.github@other'), Lxicon.extensions);
	assert.equal(getRegistryPluginIcon('other.github@ash'), Lxicon.extensions);
	assert.equal(getRegistryPluginIcon('ash.linear@ash'), Lxicon.extensions);
	assert.equal(getRegistryPluginIcon('marketplace.linear@ash'), Lxicon.extensions);
});

test('Built-in plugin update dates preserve calendar days and omit missing or invalid values', () => {
	const { window } = new JSDOM();
	try {
		const plugin = (updatedAt: unknown) => getBuiltInAgentPlugin({
			ashUiTargets: ['agents'], ashAgentPlugin: { updatedAt },
		}, window.document);
		assert.equal(plugin('2024-02-29')?.updatedAt, '2024-02-29');
		for (const value of [undefined, 0, '2025-02-29', '2026-13-01', '2026-01-01T00:00:00Z']) {
			const item = plugin(value);
			assert.ok(item);
			assert.equal(item.updatedAt, undefined);
		}
	} finally {
		window.close();
	}
});

test('Built-in plugin overviews omit unresolved translations and accept only public HTTPS connector URLs', () => {
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	const connector = { accountProvider: 'github', url: 'https://api.github.com', toolSet: 'core.github' };
	const parse = (overview: unknown, value: unknown) => getBuiltInAgentPlugin({
		ashUiTargets: ['agents'], ashAgentPlugin: { overview, connector: value },
	}, window.document);
	assert.deepEqual(parse('Longer description', connector)?.connector, connector);
	assert.equal(parse('Longer description', connector)?.overview, 'Longer description');
	const api = { accountProvider: connector.accountProvider, apiUrl: connector.url, toolSet: connector.toolSet };
	assert.deepEqual(parse('', api)?.connector, api);
	const remote = { ...connector, url: 'https://api.githubcopilot.com/mcp/' };
	assert.deepEqual(parse('', remote)?.connector, remote);
	const mcp = { connectorId: 'builtin:ash.github:connector:github', url: remote.url };
	assert.deepEqual(parse('', { ...connector, mcp })?.connector?.mcp, mcp);
	assert.equal(parse('', { ...connector, mcp: { ...mcp, connectorId: 'other' } })?.connector?.mcp, undefined);
	assert.equal(parse('%overview%', connector)?.overview, undefined);
	for (const url of [undefined, 42, 'not a URL', 'http://api.github.com', 'https://user@api.github.com', 'https://api.github.com/?query=value']) {
		assert.equal(parse('', { ...connector, url })?.connector, undefined);
		assert.equal(parse('', { ...api, apiUrl: url })?.connector, undefined);
		assert.deepEqual(parse('', { ...connector, mcp: { ...mcp, url } })?.connector, connector);
	}
	assert.equal(parse('', { ...connector, accountProvider: 'unknown' })?.connector, undefined);
	assert.equal(parse('', { ...connector, toolSet: 'mcp/github' })?.connector, undefined);
});

test('built-in plugin skill declarations use unique skill names and cannot select another source', () => {
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	const parse = (skills: unknown) => getBuiltInAgentPlugin({
		ashUiTargets: ['agents'], ashAgentPlugin: { skills },
	}, window.document)?.skills;
	assert.deepEqual(parse(['github-workflow', 'github-workflow', 'review', 1, {}, 'user:review', 'bad--name', 'a'.repeat(65)]), ['github-workflow', 'review']);
	assert.deepEqual(parse(undefined), []);
	assert.deepEqual(parse('review'), []);
});

test('input descriptions omit unresolved, empty and invalid entries in the plugin manifest', () => {
	const { window } = new JSDOM();
	using cleanup = { [Symbol.dispose]: () => window.close() };
	const plugin = getBuiltInAgentPlugin({
		ashUiTargets: ['agents'], ashAgentPlugin: {
			inputDescriptions: { owner: 'Repository owner', number: '%input.number%', title: 42, body: '  ' },
		},
	}, window.document);
	assert.deepEqual(plugin?.inputDescriptions, new Map([['owner', 'Repository owner']]));
});
