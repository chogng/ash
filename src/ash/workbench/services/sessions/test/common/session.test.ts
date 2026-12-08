import assert from 'node:assert/strict';
import { test } from 'mocha';
import { parseSessionIdentity, sessionIdentity } from '../../common/session.js';

test('qualified identity round-trips opaque backend IDs and rejects noncanonical aliases', () => {
	const id = sessionIdentity('ssh:host/one', 'opaque:/会话%id', 'primary');
	assert.deepEqual(parseSessionIdentity(id, 'primary'), { providerId: 'ssh:host/one', backendSessionId: 'opaque:/会话%id' });
	assert.equal(sessionIdentity('primary', 'legacy-id', 'primary'), 'legacy-id');
	assert.deepEqual(parseSessionIdentity('legacy-id', 'primary'), { providerId: 'primary', backendSessionId: 'legacy-id' });
	assert.throws(() => parseSessionIdentity('ash-session:%72emote/same', 'primary'));
});
