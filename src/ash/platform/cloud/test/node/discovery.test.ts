import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { isPairingOrigin, pairingCode, parseCloudServerOrigin, parsePairingInvite, privateChatOrigin } from '../../common/cloud.js';
import { pairCloud } from '../../node/pairing.js';
import { discoveredOrigin } from '../../node/discovery.js';

suite('Ash Cloud configuration and discovery', () => {
	test('requires an explicit secure origin and derives the private listener on the same server', () => {
		for (const bad of ['', undefined, 'http://192.168.1.9', 'https://evil@host', 'https://host/path', 'https://host:65535']) {
			assert.equal(parseCloudServerOrigin(bad), undefined);
		}
		assert.equal(parseCloudServerOrigin('https://192.168.1.9:8876/'), 'https://192.168.1.9:8876');
		assert.equal(privateChatOrigin('https://192.168.1.9:8876'), 'https://192.168.1.9:8877');
	});
	test('pairs only private HTTPS IPv4 listeners, without paths or credentials', async () => {
		const code = '01234-56789-ABCDE-FGHJK';
		assert.equal(pairingCode(' o1234-56789 abcde-fghjk '), '0123456789ABCDEFGHJK');
		assert.equal(pairingCode('123456'), undefined);
		assert.equal(pairingCode(code + 'U'), undefined);
		for (const ip of ['10.1.2.3', '192.168.2.8', '172.16.0.1', '172.31.255.8']) {
			assert.equal(isPairingOrigin('https://' + ip + ':8876'), true);
		}
		for (const origin of ['http://127.0.0.1:8876', 'https://192.168.1.1:8876/', 'https://192.168.1.1:8876/path',
			'https://192.168.1.1.example.org:8876', 'https://192.168.1.1@host:8876', 'https://172.32.0.1:8876',
			'https://172.15.0.1:8876', 'https://10.0.0.1', 'https://10.0.0.1:65535', 'https://203.0.113.7:8876']) {
			assert.equal(isPairingOrigin(origin), false);
			await assert.rejects(pairCloud(origin, code), /Invalid pairing request/);
		}
	});
	test('accepts the CLI v1 QR payload only for canonical private endpoints', () => {
		const code = '0123456789ABCDEFGHJK';
		const sample = 'ASH-CLOUD/1/PAIR/192.168.1.10:8876/' + code;
		assert.deepEqual(parsePairingInvite(sample), { origin: 'https://192.168.1.10:8876', code });
		for (const invalid of [sample.replace('/1/', '/2/'), sample.toLowerCase(), sample + '\\n', sample + '?extra', sample.replace('K', 'I'),
		...['localhost:8876', '127.0.0.1:8876', '203.0.113.1:8876', '10.0.0.1:08876', '10.0.0.1:65535', '10.0.0.1:443', '10.1:8876', '10.0.0.1:8876@evil'].map(host => sample.replace('192.168.1.10:8876', host))]) {
			assert.equal(parsePairingInvite(invalid), undefined);
		}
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
