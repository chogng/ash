import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { buildOpenSessionLinkUri } from '../../../agentHost/common/openSessionLink.js';
import { mobileDestination, mobileInvitation, parseMobileRelay } from '../../common/mobileAccess.js';

suite('Mobile conversation invitations', () => {
	const link = 'https://desktop.test/browser/sessions/sessions.html#ash-endpoint=https%3A%2F%2Fdesktop.test&ash-ticket=once';
	const thread = { sessionId: 's/?id=a&b#c', threadId: 't+/%= ?', connectionAuthority: 'local' };

	test('a phone relay selects an OpenSSH alias and an unprivileged loopback port', () => {
		assert.deepEqual(parseMobileRelay('Home-Relay'), { alias: 'home-relay', port: 5175 });
		assert.deepEqual(parseMobileRelay('ash.example:49152'), { alias: 'ash.example', port: 49152 });
		for (const value of ['-oProxyCommand=bad', 'user@host', 'relay:1', 'relay:0', 'relay:65536', 'relay:5175:host', 'host:8080/path', 'relay:', '']) {
			assert.equal(parseMobileRelay(value), undefined);
		}
	});

	test('round trips the selected mode and local thread in the fragment only', () => {
		for (const mode of ['chat', 'code'] as const) {
			const url = new URL(mobileInvitation(link, mode, thread));
			assert.equal(url.search, '');
			assert.equal(url.pathname, new URL(link).pathname);
			assert.equal(new URLSearchParams(url.hash.slice(1)).get('ash-ticket'), 'once');
			assert.deepEqual(mobileDestination(url), { mode, conversation: { sessionId: thread.sessionId, threadId: thread.threadId } });
		}
	});

	test('a remote conversation falls back to the local catalog', () => {
		const url = new URL(mobileInvitation(link, 'chat', { ...thread, connectionAuthority: 'ssh' }));
		assert.deepEqual(mobileDestination(url), { mode: 'chat' });
	});

	test('rejects foreign authorities, malformed destinations and unrelated navigations', () => {
		const url = new URL(mobileInvitation(link, 'code', thread));
		assert.equal(mobileDestination({ origin: 'https://other.test', hash: url.hash }), undefined);
		for (const [key, value] of [
			['ash-mode', 'other'], ['ash-ticket', ''], ['ash-conversation', 'broken'],
			['ash-conversation', buildOpenSessionLinkUri('s', 't', 'ssh').toString()],
			['ash-conversation', buildOpenSessionLinkUri('ash-session:ssh:s', 't', 'local').toString()],
		]) {
			const params = new URLSearchParams(url.hash.slice(1));
			params.set(key, value);
			assert.equal(mobileDestination({ origin: url.origin, hash: '#' + params.toString() }), undefined);
		}
	});
});
