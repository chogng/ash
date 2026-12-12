import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { getBuiltInAgentPlugin } from '../../browser/agentPluginEditor/agentPluginItems.js';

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
	const remote = { ...connector, url: 'https://api.githubcopilot.com/mcp/' };
	assert.deepEqual(parse('', remote)?.connector, remote);
	assert.equal(parse('%overview%', connector)?.overview, undefined);
	for (const url of [undefined, 42, 'not a URL', 'http://api.github.com', 'https://user@api.github.com', 'https://api.github.com/?query=value']) {
		assert.equal(parse('', { ...connector, url })?.connector, undefined);
	}
	assert.equal(parse('', { ...connector, accountProvider: 'unknown' })?.connector, undefined);
	assert.equal(parse('', { ...connector, toolSet: 'mcp/github' })?.connector, undefined);
});
