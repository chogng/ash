import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { cloudOrigin, privateChatOrigin } from '../../common/ashCloud.js';
import { discoveredOrigin } from '../../node/discovery.js';

suite('Ash Cloud configuration and discovery', () => {
	test('requires an explicit secure origin and derives the private listener on the same server', () => {
		for (const bad of ['', undefined, 'http://192.168.1.9', 'https://evil@host', 'https://host/path', 'https://host:65535']) {
			assert.equal(cloudOrigin(bad), undefined);
		}
		assert.equal(cloudOrigin('https://192.168.1.9:8876/'), 'https://192.168.1.9:8876');
		assert.equal(privateChatOrigin('https://192.168.1.9:8876'), 'https://192.168.1.9:8877');
	});
	test('accepts only a matching, on-subnet reply and never trusts advertised hostnames', () => {
		const nonce = '1'.repeat(32);
		const match = (message: string, peer = '192.168.1.9') => discoveredOrigin(message, nonce, peer, '192.168.1.8', '255.255.255.0');
		const valid = 'ASH-CLOUD/1 ' + nonce + ' 8876';
		assert.equal(match(valid), 'https://192.168.1.9:8876');
		assert.equal(match(valid, '192.168.2.9'), undefined);
		assert.equal(match(valid, '203.0.113.1'), undefined);
		assert.equal(match(valid + ' other.example'), undefined);
		assert.equal(match(valid.replace(nonce, '0'.repeat(32))), undefined);
		assert.equal(match(valid.replace('8876', '65535')), undefined);
	});
});
